import { OUTAGE_CODES, outageResumeMinutes } from "./outage-recovery";
import { pilotSettings } from "@/lib/private-pilot";
import { processingFailure } from "@/lib/agent/processing-error";
import { query, transaction, type Queryable } from "@/lib/db";
import type { NormalizedInboundMessage } from "@/lib/channels/types";
import type { Channel, Conversation, Message } from "@/lib/types";
import { stagingInstagramTesterAllows } from "./instagram-staging-test";
import { OPERATIONAL_FAILURE_REASON, openOperationalHandover } from "./operational-handover";
import { debounceInboundJob } from "./inbound-coalesce";

export type InboundJob = {
  id: string;
  client_id: string;
  channel_id: string;
  conversation_id: string;
  message_id: string;
  status: "pending" | "processing" | "failed" | "completed" | "skipped" | "dead";
  attempt_count: number;
  sequence: string;
};

export type IngestedInbound = {
  duplicate: boolean;
  jobId: string;
  conversationId: string;
  messageId: string;
};

const MAX_ATTEMPTS = 5;

export type IngestOptions = {
  /** Hold the new job so rapid follow-ups join one turn (see inbound-coalesce). */
  debounceSeconds?: number;
};

export async function ingestInboundMessage(inbound: NormalizedInboundMessage,
  existingTransaction?: Queryable, options: IngestOptions = {}): Promise<IngestedInbound> {
  if (!inbound.externalMessageId || !inbound.externalThreadId) {
    throw new Error("Inbound provider identity is missing.");
  }
  const ingest = async (db: Queryable) => {
    const channelResult = await db.query<Channel>(
      "select * from channels where id = $1 and kind = $2 for share",
      [inbound.channelId, inbound.channelKind],
    );
    const channel = channelResult.rows[0];
    if (!channel) throw new Error("Inbound channel not found.");
    if (channel.status !== "active") throw new Error("Inbound channel is disabled or inactive.");
    if (!stagingInstagramTesterAllows(channel, inbound.externalThreadId)) throw new Error("Staging test sender not allowed.");

    const pilot = await pilotSettings(channel.client_id, db, true);
    const conversation = await db.query<Conversation>(
      `insert into conversations (client_id, channel_id, external_thread_id, customer_name, customer_handle)
       values ($1, $2, $3, $4, $5)
       on conflict (channel_id, external_thread_id) where deleted_at is null do update set
         customer_name = coalesce(excluded.customer_name, conversations.customer_name),
         customer_handle = excluded.customer_handle, last_message_at = now()
       returning *`,
      [channel.client_id, channel.id, inbound.externalThreadId,
        inbound.customerName ?? null, inbound.customerHandle],
    );
    const inserted = await db.query<Message>(
      `insert into messages (conversation_id, client_id, channel_id, external_message_id, sender_role, body, metadata)
       values ($1, $2, $3, $4, 'customer', $5, $6)
       on conflict (channel_id, external_message_id) do nothing returning *`,
      [conversation.rows[0].id, channel.client_id, channel.id, inbound.externalMessageId,
        inbound.text, { raw: inbound.raw, channelKind: inbound.channelKind,
          aiPausedAtIngestion: conversation.rows[0].status !== "active" || pilot?.paused === true,
          providerOccurredAt: inbound.occurredAt ?? null,
          unsupportedMediaType: inbound.unsupportedMediaType ?? null }],
    );
    const message = inserted.rows[0] ?? (await db.query<Message>(
      "select * from messages where channel_id = $1 and external_message_id = $2 and client_id = $3",
      [channel.id, inbound.externalMessageId, channel.client_id],
    )).rows[0];
    if (!message || message.conversation_id !== conversation.rows[0].id || message.sender_role !== "customer") {
      throw new Error("Inbound provider message identity conflicts with an existing message.");
    }
    const job = await db.query<InboundJob>(
      `insert into inbound_jobs (client_id, channel_id, conversation_id, message_id)
       values ($1, $2, $3, $4)
       on conflict (message_id) do update set updated_at = inbound_jobs.updated_at
       returning *`,
      [channel.client_id, channel.id, conversation.rows[0].id, message.id],
    );
    if (inserted.rows[0] && options.debounceSeconds) await debounceInboundJob(db, job.rows[0], options.debounceSeconds);
    return {
      duplicate: !inserted.rows[0], jobId: job.rows[0].id,
      conversationId: conversation.rows[0].id, messageId: message.id,
    };
  };
  // the channel share lock, conversation upsert and unique message/job keys
  // serialize this ingestion without repeatable snapshots aborting duplicates.
  return existingTransaction ? ingest(existingTransaction) : transaction(ingest);
}

export async function ingestInboundMessages(messages: NormalizedInboundMessage[], options: IngestOptions = {}): Promise<{
  ok: true; accepted: number; duplicates: number; jobIds: string[];
}> {
  const jobIds: string[] = [];
  let duplicates = 0;
  for (const message of messages) {
    const ingested = await ingestInboundMessage(message, undefined, options);
    jobIds.push(ingested.jobId);
    if (ingested.duplicate) duplicates += 1;
  }
  return { ok: true, accepted: messages.length, duplicates, jobIds };
}

// Fair across businesses: the candidate comes from the business served least
// recently (inbound_client_turns), then the oldest eligible job. Per-conversation
// order is preserved: a job waits for every earlier job in its conversation to
// finish. A dead job is finished for ordering because it has been handed to a
// person; it no longer blocks later messages. A business with owner chat first
// on holds its recent jobs while its owner is chatting with Pronto AI.
export async function claimInboundJob(input: { jobId?: string; leaseSeconds?: number; clientId?: string; channelId?: string } = {}): Promise<InboundJob | null> {
  const leaseSeconds = Math.min(Math.max(input.leaseSeconds ?? 120, 10), 900);
  const result = await query<InboundJob>(
    `with candidate as (
       select j.id from inbound_jobs j
       left join inbound_client_turns turn on turn.client_id = j.client_id
       where ($1::uuid is null or j.id = $1::uuid)
         and ($4::uuid is null or j.client_id = $4::uuid)
         and ($5::uuid is null or j.channel_id = $5::uuid)
         and j.attempt_count < $2
         and ((j.status in ('pending', 'failed') and j.available_at <= now())
              or (j.status = 'processing' and j.lease_expires_at <= now()))
         -- Owner chat first: hold this business's recent jobs while its owner is mid-chat.
         and not exists (
           select 1 from private_pilot_settings owner_hold
           where owner_hold.client_id = j.client_id and owner_hold.owner_chat_first
             and owner_hold.owner_chat_until > now() and j.created_at > now() - interval '3 minutes'
         )
         and not exists (
           select 1 from inbound_jobs earlier
           where earlier.conversation_id = j.conversation_id
             and earlier.sequence < j.sequence
             and earlier.status not in ('completed', 'skipped', 'dead')
         )
       order by turn.last_claimed_at asc nulls first, j.sequence
       for update of j skip locked limit 1
     ), claimed as (
       update inbound_jobs j set status = 'processing', attempt_count = attempt_count + 1,
         lease_expires_at = now() + make_interval(secs => $3::int), updated_at = now()
       from candidate where j.id = candidate.id returning j.*
     ), served as (
       insert into inbound_client_turns (client_id, last_claimed_at)
       select client_id, clock_timestamp() from claimed
       on conflict (client_id) do update set last_claimed_at = excluded.last_claimed_at
     )
     select * from claimed`,
    [input.jobId ?? null, MAX_ATTEMPTS, leaseSeconds, input.clientId ?? null, input.channelId ?? null],
  );
  return result.rows[0] ?? null;
}

export async function finishInboundJob(job: InboundJob, outcome: "completed" | "skipped"): Promise<void> {
  await query(
    `update inbound_jobs set status = $3, completed_at = now(), lease_expires_at = null,
       last_error = null, failure_code = null, failure_provider = null, updated_at = now()
     where id = $1 and client_id = $2 and status = 'processing' and attempt_count = $4`,
    [job.id, job.client_id, outcome, job.attempt_count],
  );
}

export async function failInboundJob(job: InboundJob, error: unknown): Promise<void> {
  const failure = processingFailure(error);
  const delaySeconds = Math.max(Math.min(300, 5 * 2 ** (job.attempt_count - 1)), failure.delaySeconds ?? 0);
  await transaction(async (db) => {
    const updated = await db.query<Pick<InboundJob, "client_id" | "conversation_id" | "message_id" | "status">>(
      `update inbound_jobs set status = case when $9 and created_at < now()-interval '15 minutes' then 'dead' else $3 end,
         attempt_count=case when $9 then greatest(0,attempt_count-1) else attempt_count end,
         available_at = now() + make_interval(secs => $4::int), lease_expires_at = null,
         last_error = $5, failure_code=$7, failure_provider=$8, updated_at = now()
       where id = $1 and client_id = $2 and status = 'processing' and attempt_count = $6
       returning client_id, conversation_id, message_id, status`,
      [job.id, job.client_id, !failure.retryable || (!failure.deferred && job.attempt_count >= MAX_ATTEMPTS) ? "dead" : "failed",
        delaySeconds, error instanceof Error ? `Processing failed (${error.name}).` : "Processing failed.",
        job.attempt_count, failure.code, failure.provider, Boolean(failure.deferred)],
    );
    const row = updated.rows[0];
    if (row?.status === "dead") await handOverDeadInboundJob(db, row, failure.code);
  });
}

export async function expireExhaustedInboundLeases(): Promise<number> {
  return transaction(async (db) => {
    const result = await db.query<Pick<InboundJob, "client_id" | "conversation_id" | "message_id">>(
      `update inbound_jobs set status = 'dead', lease_expires_at = null, updated_at = now(),
         last_error = coalesce(last_error, 'Worker lease expired after final attempt.')
       where status = 'processing' and attempt_count >= $1 and lease_expires_at <= now()
       returning client_id, conversation_id, message_id`,
      [MAX_ATTEMPTS],
    );
    for (const row of result.rows) await handOverDeadInboundJob(db, row, "lease_expired");
    return result.rowCount ?? 0;
  });
}

/**
 * A dead job will not be answered automatically. Flag a person with a silent
 * operational handover so the customer is not left waiting unseen. Later
 * messages then follow the normal human-ownership rules (stored and skipped).
 * Synthetic customer-simulator sessions keep their explicit retry controls and
 * create no staff task.
 */
async function handOverDeadInboundJob(db: Queryable,
  job: Pick<InboundJob, "client_id" | "conversation_id" | "message_id">, failureCode: string): Promise<void> {
  const simulator = await db.query(
    `select 1 from conversations c join channels ch on ch.id = c.channel_id and ch.client_id = c.client_id
     where c.id = $1 and c.client_id = $2 and ch.kind = 'console'`,
    [job.conversation_id, job.client_id]);
  if (simulator.rowCount) return;
  await openOperationalHandover(db, { clientId: job.client_id, conversationId: job.conversation_id,
    customerMessageId: job.message_id, reasonCode: OPERATIONAL_FAILURE_REASON,
    reasonDetail: `Pronto stopped processing this message automatically (${failureCode}). Reply from your messaging app; ${OUTAGE_CODES.includes(failureCode) && outageResumeMinutes()
      ? "if the AI service recovers soon, Pronto may answer it unless you reply first."
      : "an operator can retry it after the cause is fixed."}` });
}
