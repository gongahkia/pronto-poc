import { pilotSettings } from "@/lib/private-pilot";
import { answeredMessageIds, turnChanged, withdrawReply } from "@/lib/channels/inbound-unsend";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import {selfServeUIEnabled} from '@/lib/self-serve/settings';
import {getSettings} from '@/lib/self-serve/store';
import { sendChannelText } from "@/lib/channels/dispatch";
import { recordOutboundHealth } from "@/lib/channels/health";
import { policyFromOutboundMetadata } from "@/lib/channels/policy";
import { query, transaction, type Queryable } from "@/lib/db";
import { recordErrorEvent } from "@/lib/error-tracking";
import { logInfo, logWarn, redactErrorMessage } from "@/lib/logger";
import { AmbiguousProviderAcceptanceError, ChannelPolicyError, ProviderSendError } from "@/lib/channels/provider-error";
import { ownerQuietResumeMinutes, uncertainBlockMinutes } from "./reply-timing";
import { logDeliveryDebug, providerIdentifierHash, withDeliveryDebugContext } from "./delivery-debug";
import { CONFIGURATION_CHANGED_REASON, openOperationalHandover } from "./operational-handover";

export type OutboundMessage = {
  id: string;
  client_id: string;
  conversation_id: string | null;
  escalation_id: string | null;
  channel_id: string;
  external_thread_id: string;
  body: string;
  status: "pending" | "sending" | "sent" | "failed" | "suppressed" | "uncertain" | "dead";
  attempt_count: number;
  last_error: string | null;
  idempotency_key: string;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
  sent_at: Date | null;
};

export type EnqueueOutboundInput = {
  clientId: string;
  conversationId?: string | null;
  escalationId?: string | null;
  channelId: string;
  externalThreadId: string;
  body: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
};

export type OutboundFlushResult =
  | { status: "sent"; outboundMessageId: string }
  | { status: "failed"; outboundMessageId: string; error: string }
  | { status: "skipped"; outboundMessageId: string; reason: string };

export type OutboundFlushOptions = {
  requestId?: string;
  clientId?: string;
  staleSendingMinutes?: number;
  maxAttempts?: number;
  /** Scheduled worker retries wait for `available_at`; explicit flushes by id do not. */
  respectBackoff?: boolean;
};

export type OutboundRetryBatchInput = OutboundFlushOptions & {
  limit?: number;
};

export type OutboundRetryBatchResult = {
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
  results: OutboundFlushResult[];
};

const DEFAULT_STALE_SENDING_MINUTES = normalizePositiveInteger(
  Number(process.env.PRONTO_OUTBOX_STALE_SENDING_MINUTES), 10);
const DEFAULT_MAX_ATTEMPTS = normalizePositiveInteger(Number(process.env.PRONTO_OUTBOX_MAX_ATTEMPTS), 5);
const DEFAULT_RETRY_LIMIT = normalizePositiveInteger(Number(process.env.PRONTO_OUTBOX_RETRY_LIMIT), 25);

// Exponential retry backoff after a retryable provider failure (attempt 1..n).
const RETRY_BACKOFF_SECONDS = [30, 120, 480, 1800];
const MAX_RETRY_BACKOFF_SECONDS = 1800;
const MESSAGING_WINDOW_CLOSED =
  "Messaging window closed: the customer's last message is more than 24 hours old, so Meta will not accept this reply.";

/** Exponential backoff with ±20% jitter, capped at 30 minutes. */
export function outboundRetryDelaySeconds(attempt: number, random: () => number = Math.random): number {
  const base = RETRY_BACKOFF_SECONDS[Math.min(Math.max(attempt, 1), RETRY_BACKOFF_SECONDS.length) - 1];
  return Math.max(1, Math.min(MAX_RETRY_BACKOFF_SECONDS, Math.round(base * (0.8 + 0.4 * random()))));
}

const earlierReplyInThread = `select 1 from outbound_messages earlier
  where earlier.client_id = outbound.client_id and earlier.channel_id = outbound.channel_id
    and earlier.external_thread_id = outbound.external_thread_id
    and (earlier.created_at, earlier.id) < (outbound.created_at, outbound.id)`;
// An uncertain row stays for operator reconciliation and is never resent, but
// after the configured timeout it stops holding later replies in the thread.
const blockingUncertain = () => `(earlier.status = 'uncertain'
  and earlier.updated_at > now() - make_interval(mins => ${uncertainBlockMinutes()}))`;
const noEarlierUnresolvedReply = () => `not exists (${earlierReplyInThread}
  and (earlier.status in ('pending', 'failed', 'sending') or ${blockingUncertain()}))`;
const noEarlierInFlightReply = () => `not exists (${earlierReplyInThread}
  and (earlier.status in ('sending') or ${blockingUncertain()}))`;
// Instagram and Messenger accept standard replies only within 24 hours of the
// customer's latest message. Null when the row has no conversation or another channel.
const messagingWindowClosesAt = (alias: string) => `(select max(coalesce((m.metadata->>'providerOccurredAt')::timestamptz,
    m.created_at)) + interval '24 hours'
  from messages m join channels ch on ch.id = m.channel_id and ch.client_id = m.client_id
  where m.client_id = ${alias}.client_id and m.conversation_id = ${alias}.conversation_id
    and m.sender_role = 'customer' and ch.kind in ('instagram', 'messenger'))`;

export async function enqueueOutboundMessage(
  db: Queryable,
  input: EnqueueOutboundInput,
): Promise<OutboundMessage> {
  const result = await db.query<OutboundMessage>(
    `
      insert into outbound_messages (
        client_id,
        conversation_id,
        escalation_id,
        channel_id,
        external_thread_id,
        body,
        idempotency_key,
        metadata
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8)
      on conflict (client_id, idempotency_key) do update set
        idempotency_key = excluded.idempotency_key
      returning *
    `,
    [
      input.clientId,
      input.conversationId ?? null,
      input.escalationId ?? null,
      input.channelId,
      input.externalThreadId,
      input.body,
      input.idempotencyKey,
      input.metadata ?? {},
    ],
  );

  return result.rows[0];
}

export async function flushOutboundMessage(
  outboundMessageId: string,
  options: OutboundFlushOptions = {},
): Promise<OutboundFlushResult> {
  const maxAttempts = normalizePositiveInteger(
    options.maxAttempts,
    DEFAULT_MAX_ATTEMPTS,
  );
  const windowClosed = `coalesce(${messagingWindowClosesAt("outbound")} <= now(), false)`;
  const claimed = await query<OutboundMessage>(
    `
      update outbound_messages outbound
      set status = case when ${windowClosed} then 'dead' else 'sending' end,
          last_error = case when ${windowClosed} then $5 else outbound.last_error end,
          attempt_count = attempt_count + 1,
          updated_at = now()
      where outbound.id = $1
        and ($2::uuid is null or outbound.client_id = $2::uuid)
        and outbound.attempt_count < $3
        and outbound.status in ('pending', 'failed')
        and ($4::boolean is not true or outbound.available_at <= now())
        and ${noEarlierUnresolvedReply()}
      returning outbound.*
    `,
    [outboundMessageId, options.clientId ?? null, maxAttempts, options.respectBackoff === true, MESSAGING_WINDOW_CLOSED],
  );
  const outbound = claimed.rows[0];
  if (outbound?.status === "dead") {
    logWarn("outbox.messaging_window_closed", { requestId: options.requestId, outboundMessageId: outbound.id,
      clientId: outbound.client_id, conversationId: outbound.conversation_id, channelId: outbound.channel_id });
    await recordErrorEvent({ eventName: "outbox.messaging_window_closed", source: "outbound", severity: "error",
      requestId: options.requestId ?? null, clientId: outbound.client_id, channelId: outbound.channel_id,
      message: MESSAGING_WINDOW_CLOSED, metadata: { outboundMessageId: outbound.id, conversationId: outbound.conversation_id } });
    return { status: "failed", outboundMessageId: outbound.id, error: MESSAGING_WINDOW_CLOSED };
  }
  if (!outbound) {
    logDeliveryDebug("delivery.claim_skipped", { requestId: options.requestId, outboundMessageId, reason: "not_claimable" });
    logInfo("outbox.flush_skipped", {
      requestId: options.requestId,
      outboundMessageId,
      reason: "not_retryable",
    });
    return {
      status: "skipped",
      outboundMessageId,
      reason: "Outbound message is not retryable.",
    };
  }

  return withDeliveryDebugContext({ outboundMessageId: outbound.id, clientId: outbound.client_id,
    channelId: outbound.channel_id, conversationId: outbound.conversation_id, attemptCount: outbound.attempt_count,
    escalationId: outbound.escalation_id,
    customerMessageId: typeof outbound.metadata.customerMessageId === "string" ? outbound.metadata.customerMessageId : undefined,
    requestId: options.requestId }, () => deliverClaimedOutbound(outbound, options, maxAttempts));
}

async function deliverClaimedOutbound(outbound: OutboundMessage, options: OutboundFlushOptions, maxAttempts: number): Promise<OutboundFlushResult> {
  const startedAt = performance.now();
  let finalState: string = "unknown", statePersisted = false, providerReceiptHash: string | undefined;
  let outcomeRowWritten = false;
  let acceptanceState = "not_reported";
  logDeliveryDebug("delivery.attempt_started", { queueAgeMs: Math.max(0, Date.now() - new Date(outbound.created_at).getTime()) });
  logInfo("outbox.flush_claimed", {
    requestId: options.requestId,
    outboundMessageId: outbound.id,
    clientId: outbound.client_id,
    conversationId: outbound.conversation_id,
    escalationId: outbound.escalation_id,
    channelId: outbound.channel_id,
    attemptCount: outbound.attempt_count,
  });

  let sendAccepted = false;
  const ownershipTransaction = privatePilotEnabled() || (outbound.metadata.purpose === "agent_answer"||(selfServeUIEnabled()&&outbound.metadata.purpose === 'escalation_holding_reply')) && Boolean(outbound.conversation_id);
  try {
    const policy = policyFromOutboundMetadata(outbound.metadata);
    const send = async (db?: Queryable) => {
      const input = {
        channelId: outbound.channel_id, clientId: outbound.client_id,
        externalThreadId: outbound.external_thread_id, text: outbound.body,
        ...(policy ? { policy } : {}),
      };
      logDeliveryDebug("delivery.dispatch_started");
      const result = await (db ? sendChannelText(input, db) : sendChannelText(input));
      sendAccepted = true;
      acceptanceState = "reported";
      providerReceiptHash = providerIdentifierHash(result?.providerMessageId);
      logDeliveryDebug("delivery.dispatch_completed", { providerReceiptHash });
      return result;
    };
    if (ownershipTransaction) {
      const allowed = await transaction(async (db) => {
        const suppress = async (reason: string, debugReason: string) => {
          const saved = await db.query("update outbound_messages set status='suppressed',last_error=$3,updated_at=now() where client_id=$1 and id=$2",
            [outbound.client_id, outbound.id, reason]);
          outcomeRowWritten = saved.rowCount === 1; finalState = "suppressed"; acceptanceState = "not_attempted";
          logDeliveryDebug("delivery.suppressed", { reason: debugReason });
          return false;
        };
        const pilot = await pilotSettings(outbound.client_id, db, true);
        if (pilot?.paused) return suppress("Private workspace reply state changed", "workspace_paused");
        let configurationChanged = Boolean(pilot && outbound.metadata.purpose === "agent_answer" &&
          String(outbound.metadata.pilotVersion ?? "") !== String(pilot.version));
        let selfServeGuard=false;
        if(selfServeUIEnabled()){
          const settings=await getSettings(outbound.client_id,db);
          if(settings?.enabled){
            selfServeGuard=true;
            await db.query('select client_id from selfserve_settings where client_id=$1 for share',[outbound.client_id]);
            const current=await getSettings(outbound.client_id,db);
            // Self-serve handovers are silent: never deliver a holding reply.
            if(outbound.metadata.purpose==='escalation_holding_reply')
              return suppress('Self-serve handovers are silent; holding reply withheld', 'silent_handover');
            if(String(outbound.metadata.selfServeVersion??'')!==String(current?.version)) configurationChanged = true;
          }
        }
        const conversation = await db.query<{ status: string }>(
          "select status from conversations where id = $1 and client_id = $2 for share",
          [outbound.conversation_id, outbound.client_id],
        );
        // The conversation share lock serializes this check with native-owner
        // resumption. A queued older answer must not become eligible again.
        if(selfServeGuard&&outbound.metadata.purpose==='agent_answer'){
          const superseded=await db.query(`select r.id from selfserve_owner_replies r join messages m on m.client_id=r.client_id
            where r.client_id=$1 and r.channel_id=$2 and r.external_thread_id=$3 and m.id::text=$4
              and r.occurred_at>=coalesce((m.metadata->>'providerOccurredAt')::timestamptz,m.created_at)-make_interval(mins=>$5::int) limit 1`,
            [outbound.client_id,outbound.channel_id,outbound.external_thread_id,String(outbound.metadata.customerMessageId??''),ownerQuietResumeMinutes()]);
          if(superseded.rowCount) return suppress('A native owner reply superseded this customer turn', 'native_owner_reply');
        }
        if (outbound.metadata.purpose === "agent_answer" && await turnChanged(db, outbound.client_id,
            answeredMessageIds(outbound.metadata), Number(outbound.metadata.turnEdits ?? 0))) {
          await withdrawReply(db, outbound);
          outcomeRowWritten = true; finalState = "suppressed"; acceptanceState = "not_attempted";
          logDeliveryDebug("delivery.suppressed", { reason: "message_unsent_or_edited" });
          return false;
        }
        const open = await db.query<{ id: string }>(
          "select id from escalations where conversation_id = $1 and client_id = $2 and (status='claimed' or (status='open' and not allow_ai_followups)) limit 1",
          [outbound.conversation_id, outbound.client_id],
        );
        logDeliveryDebug("delivery.ownership_checked", { conversationState: conversation.rows[0]?.status ?? "missing",
          staffReviewBlocks: Boolean(open.rows[0]), elapsedMs: Math.round(performance.now() - startedAt) });
        if (outbound.metadata.purpose === "agent_answer" && (conversation.rows[0]?.status !== "active" || open.rows[0]))
          return suppress("Human-owned conversation", "human_owned");
        if (configurationChanged) {
          // Never drop a reply silently: regenerate once under the new revision,
          // otherwise hand the conversation to a person.
          const outcome = await replaceStaleAnswer(db, outbound);
          outcomeRowWritten = true; finalState = "suppressed"; acceptanceState = "not_attempted";
          logDeliveryDebug("delivery.suppressed", { reason: `configuration_changed_${outcome}` });
          return false;
        }
        const sent = await send(db);
        const saved = await db.query(
          "update outbound_messages set status = 'sent', sent_at = now(), last_error = null, metadata = metadata || $3::jsonb, updated_at = now() where id = $1 and client_id = $2",
          [outbound.id, outbound.client_id, JSON.stringify(sent?.providerMessageId ? { providerMessageId: sent.providerMessageId } : {})],
        );
        outcomeRowWritten = saved.rowCount === 1;
        return true;
      });
      if (!allowed) { statePersisted = outcomeRowWritten; return { status: "skipped", outboundMessageId: outbound.id,
        reason: "AI reply suppressed before delivery." }; }
    } else {
      const sent = await send();
      const saved = await query(
        "update outbound_messages set status = 'sent', sent_at = now(), last_error = null, metadata = metadata || $3::jsonb, updated_at = now() where id = $1 and client_id = $2",
        [outbound.id, outbound.client_id, JSON.stringify(sent?.providerMessageId ? { providerMessageId: sent.providerMessageId } : {})],
      );
      outcomeRowWritten = saved.rowCount === 1;
    }
    finalState = "sent"; statePersisted = outcomeRowWritten;
    if (ownershipTransaction) await recordDeliveryHealth(outbound);
    logInfo("outbox.flush_sent", {
      requestId: options.requestId,
      outboundMessageId: outbound.id,
      clientId: outbound.client_id,
      conversationId: outbound.conversation_id,
      escalationId: outbound.escalation_id,
      channelId: outbound.channel_id,
      attemptCount: outbound.attempt_count,
    });
    return { status: "sent", outboundMessageId: outbound.id };
  } catch (error) {
    const message = errorToMessage(error);
    const status = sendAccepted || error instanceof AmbiguousProviderAcceptanceError ||
      (error instanceof ProviderSendError && error.ambiguous) ||
      (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
      ? "uncertain"
      : error instanceof ChannelPolicyError || (error instanceof ProviderSendError && !error.retryable) ||
          outbound.attempt_count >= maxAttempts
        ? "dead" : "failed";
    finalState = status;
    acceptanceState = sendAccepted ? "reported" : status === "uncertain" ? "unknown" :
      error instanceof ProviderSendError ? "rejected" : "not_reported";
    logDeliveryDebug("delivery.failure_classified", { finalState, acceptanceState,
      errorClass: error instanceof ProviderSendError ? "provider_rejection" : error instanceof AmbiguousProviderAcceptanceError
        ? "acceptance_unknown" : error instanceof ChannelPolicyError ? "policy" : "internal_or_transport" });
    // A retryable failure waits with backoff. If the Instagram/Messenger
    // window would close before the next attempt, stop now with a clear reason.
    const retryDelaySeconds = outboundRetryDelaySeconds(outbound.attempt_count);
    const windowCloses = `coalesce(${messagingWindowClosesAt("o")} <= now() + make_interval(secs => $5::int), false)`;
    const saved = await query<{ status: OutboundMessage["status"] }>(
      `
        update outbound_messages o
        set status = case when $4 = 'failed' and ${windowCloses} then 'dead' else $4 end,
            last_error = case when $4 = 'failed' and ${windowCloses} then $6 else $2 end,
            available_at = case when $4 = 'failed' then now() + make_interval(secs => $5::int) else o.available_at end,
            updated_at = now()
        where o.id = $1 and o.client_id = $3
        returning o.status
      `,
      [outbound.id, message, outbound.client_id, status, retryDelaySeconds, `${MESSAGING_WINDOW_CLOSED} Last error: ${message}`],
    );
    statePersisted = saved.rowCount === 1;
    if (saved.rows?.[0]?.status) finalState = saved.rows[0].status;
    if (ownershipTransaction) await recordDeliveryHealth(outbound, error);
    logWarn("outbox.flush_failed", {
      requestId: options.requestId,
      outboundMessageId: outbound.id,
      clientId: outbound.client_id,
      conversationId: outbound.conversation_id,
      escalationId: outbound.escalation_id,
      channelId: outbound.channel_id,
      attemptCount: outbound.attempt_count,
      error,
    });
    await recordErrorEvent({
      eventName: "outbox.flush_failed",
      source: "outbound",
      severity: finalState === "dead" || finalState === "uncertain" ? "error" : "warning",
      requestId: options.requestId ?? null,
      clientId: outbound.client_id,
      channelId: outbound.channel_id,
      message,
      metadata: {
        outboundMessageId: outbound.id,
        conversationId: outbound.conversation_id,
        escalationId: outbound.escalation_id,
        attemptCount: outbound.attempt_count,
      },
    });
    return { status: "failed", outboundMessageId: outbound.id, error: message };
  } finally {
    logDeliveryDebug("delivery.attempt_finished", { finalState, statePersisted, acceptanceState,
      providerReceiptHash, elapsedMs: Math.round(performance.now() - startedAt) });
  }
}

const MAX_ANSWER_REGENERATIONS = 1;

/**
 * A queued AI answer was generated under an older settings/rules revision.
 * Re-queue the customer's inbound job once so the answer is regenerated under
 * the current revision. If that is not safe (already regenerated, a later turn
 * was already handled, or the job is not settled), hand over silently instead
 * of dropping the reply. Runs inside the delivery ownership transaction.
 */
async function replaceStaleAnswer(db: Queryable, outbound: OutboundMessage): Promise<"regenerated" | "handed_over" | "withheld"> {
  const customerMessageId = typeof outbound.metadata.customerMessageId === "string" ? outbound.metadata.customerMessageId : null;
  const agentMessageId = typeof outbound.metadata.agentMessageId === "string" ? outbound.metadata.agentMessageId : null;
  const customer = (await db.query<{ id: string; metadata: Record<string, unknown> }>(
    `select id, metadata from messages where client_id = $1 and conversation_id = $2 and sender_role = 'customer'
       and ($3::text is null or id::text = $3) order by created_at desc, id desc limit 1 for update`,
    [outbound.client_id, outbound.conversation_id, customerMessageId])).rows[0];
  const job = customerMessageId && customer ? (await db.query<{ id: string; status: string; sequence: string }>(
    "select id, status, sequence from inbound_jobs where client_id = $1 and message_id = $2 for update",
    [outbound.client_id, customer.id])).rows[0] : undefined;
  const laterHandled = job ? Boolean((await db.query(
    `select 1 from inbound_jobs where client_id = $1 and conversation_id = $2 and sequence > $3
       and status not in ('pending', 'failed') limit 1`,
    [outbound.client_id, outbound.conversation_id, job.sequence])).rowCount) : true;
  const regenerations = Number(customer?.metadata.answerRegenerations ?? 0);
  const logContext = { outboundMessageId: outbound.id, clientId: outbound.client_id, conversationId: outbound.conversation_id };
  if (customer && job?.status === "completed" && !laterHandled && agentMessageId && regenerations < MAX_ANSWER_REGENERATIONS) {
    await db.query(
      `update outbound_messages set status = 'suppressed',
         last_error = 'Configuration changed before delivery; the reply is being regenerated under the current revision.',
         idempotency_key = idempotency_key || ':superseded:' || id::text, updated_at = now()
       where client_id = $1 and id = $2`,
      [outbound.client_id, outbound.id]);
    // Retire the stale draft so recovery and the answer upsert produce a new one.
    await db.query(
      `update messages set external_message_id = external_message_id || ':superseded:' || $3::text,
         metadata = (metadata - 'customerMessageId') || jsonb_build_object('supersededCustomerMessageId', $4::text,
           'supersededReason', 'configuration_changed', 'undelivered', true)
       where client_id = $1 and id::text = $2 and conversation_id = $5 and sender_role = 'agent'`,
      [outbound.client_id, agentMessageId, outbound.id, customer.id, outbound.conversation_id]);
    await db.query(
      "update messages set metadata = metadata || jsonb_build_object('answerRegenerations', $3::int) where client_id = $1 and id = $2",
      [outbound.client_id, customer.id, regenerations + 1]);
    await db.query(
      `update inbound_jobs set status = 'pending', attempt_count = 0, available_at = now(), lease_expires_at = null,
         completed_at = null, failure_code = null, failure_provider = null,
         last_error = 'Configuration changed before delivery; regenerating once.', updated_at = now()
       where client_id = $1 and id = $2`,
      [outbound.client_id, job.id]);
    logInfo("outbox.stale_answer_regenerating", logContext);
    return "regenerated";
  }
  await db.query(
    `update outbound_messages set status = 'suppressed',
       last_error = 'Configuration changed before delivery; handed to a person instead of sending an outdated reply.',
       updated_at = now()
     where client_id = $1 and id = $2`,
    [outbound.client_id, outbound.id]);
  if (!customer || !outbound.conversation_id) {
    logWarn("outbox.stale_answer_withheld", logContext);
    return "withheld";
  }
  await openOperationalHandover(db, { clientId: outbound.client_id, conversationId: outbound.conversation_id,
    customerMessageId: customer.id, reasonCode: CONFIGURATION_CHANGED_REASON,
    reasonDetail: "Business settings changed before an AI reply was delivered, so the reply was withheld. Please reply from your messaging app." });
  logWarn("outbox.stale_answer_handed_over", logContext);
  return "handed_over";
}

async function recordDeliveryHealth(outbound: OutboundMessage, error?: unknown) {
  try { await recordOutboundHealth(outbound.channel_id, outbound.client_id, error); }
  catch (recordingError) { logWarn("channel.health_record_failed", { channelId: outbound.channel_id,
    clientId: outbound.client_id, error: recordingError }); }
}

export async function listRetryableOutboundMessages(
  input: OutboundRetryBatchInput = {},
): Promise<OutboundMessage[]> {
  const limit = normalizePositiveInteger(input.limit, DEFAULT_RETRY_LIMIT);
  const maxAttempts = normalizePositiveInteger(
    input.maxAttempts,
    DEFAULT_MAX_ATTEMPTS,
  );

  const result = await query<OutboundMessage>(
    `
      select outbound.*
      from outbound_messages outbound
      where outbound.attempt_count < $1
        and outbound.status in ('pending', 'failed')
        and ($3::uuid is null or outbound.client_id = $3::uuid)
        and outbound.available_at <= now()
        and ${noEarlierInFlightReply()}
      order by outbound.created_at, outbound.id
      limit $2
    `,
    [maxAttempts, limit, input.clientId ?? null],
  );

  return result.rows;
}

export async function markStaleOutboundUncertain(staleMinutes = DEFAULT_STALE_SENDING_MINUTES): Promise<number> {
  const result = await query(
    `update outbound_messages set status = 'uncertain', last_error = 'Worker stopped during provider send; reconcile before retry.',
       updated_at = now() where status = 'sending' and updated_at <= now() - make_interval(mins => $1::int)`,
    [normalizePositiveInteger(staleMinutes, DEFAULT_STALE_SENDING_MINUTES)],
  );
  return result.rowCount ?? 0;
}

export async function flushRetryableOutboundMessages(
  input: OutboundRetryBatchInput = {},
): Promise<OutboundRetryBatchResult> {
  const messages = await listRetryableOutboundMessages(input);
  const results: OutboundFlushResult[] = [];

  logInfo("outbox.retry_batch_started", {
    requestId: input.requestId,
    retryableCount: messages.length,
    limit: input.limit ?? DEFAULT_RETRY_LIMIT,
  });

  for (const message of messages) {
    results.push(await flushOutboundMessage(message.id, { ...input, respectBackoff: true }));
  }

  const summary = results.reduce(
    (accumulator, result) => ({
      attempted: accumulator.attempted + 1,
      sent: accumulator.sent + (result.status === "sent" ? 1 : 0),
      failed: accumulator.failed + (result.status === "failed" ? 1 : 0),
      skipped: accumulator.skipped + (result.status === "skipped" ? 1 : 0),
    }),
    { attempted: 0, sent: 0, failed: 0, skipped: 0 },
  );

  logInfo("outbox.retry_batch_completed", {
    requestId: input.requestId,
    ...summary,
  });

  return {
    ...summary,
    results,
  };
}

function errorToMessage(error: unknown): string {
  return redactErrorMessage(error);
}

function normalizePositiveInteger(
  value: number | undefined,
  fallback: number,
): number {
  if (!Number.isInteger(value) || !value || value < 1) {
    return fallback;
  }
  return value;
}
