import { query, transaction, type Queryable } from "@/lib/db";
import { logInfo } from "@/lib/logger";

/**
 * Burst control for private-pilot customer messages.
 *
 * Every customer message is stored and gets its own inbound job. A new job is
 * held for a short debounce, and an unclaimed earlier job from the same sender
 * is held a little longer (bounded) so a burst of follow-ups lands together.
 * When the worker runs the oldest job it absorbs the later, still-unclaimed
 * plain-text jobs: one model turn answers all of them, and the superseded jobs
 * are marked `skipped` with `skip_reason = 'coalesced'` and `coalesced_into`.
 *
 * The claim query and its per-conversation ordering are unchanged: a later job
 * can never be claimed before the earlier one finishes, so absorbing it cannot
 * race with its own turn.
 */

/** Seconds to hold a new pilot job so follow-ups can join it (0 disables). */
export function inboundDebounceSeconds(): number {
  const raw = process.env.PRONTO_INBOUND_DEBOUNCE_SECONDS;
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.min(60, Math.floor(value)) : 8;
}

/** Model turns one sender may trigger per rolling hour before a silent handover. */
export function senderTurnsPerHour(): number {
  const value = Number(process.env.PRONTO_SENDER_TURNS_PER_HOUR);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 20;
}

/** A burst may hold the first job for at most this many debounce periods. */
export const MAX_DEBOUNCE_PERIODS = 3;
/** Upper bound on messages answered by one turn; the rest get their own turn. */
export const MAX_COALESCED_MESSAGES = 10;

/**
 * Applies the debounce to a newly inserted job inside the ingest transaction.
 * Earlier unclaimed jobs in the conversation slide forward too, bounded by
 * MAX_DEBOUNCE_PERIODS from their own creation, so a steady stream cannot
 * postpone a reply indefinitely.
 */
export async function debounceInboundJob(db: Queryable, job: { id: string; client_id: string; conversation_id: string },
  seconds: number): Promise<void> {
  if (seconds <= 0) return;
  await db.query(
    `update inbound_jobs set available_at = greatest(available_at, now() + make_interval(secs => $4::int)), updated_at = now()
     where id = $1 and client_id = $2 and conversation_id = $3 and status = 'pending' and attempt_count = 0`,
    [job.id, job.client_id, job.conversation_id, seconds],
  );
  await db.query(
    `update inbound_jobs set available_at = greatest(available_at, least(created_at + make_interval(secs => $5::int),
       now() + make_interval(secs => $4::int))), updated_at = now()
     where client_id = $2 and conversation_id = $3 and id <> $1 and status = 'pending' and attempt_count = 0`,
    [job.id, job.client_id, job.conversation_id, seconds, seconds * MAX_DEBOUNCE_PERIODS],
  );
}

/** Number of model turns this conversation's sender used in the last hour. */
export async function recentSenderTurns(job: { id: string; client_id: string; conversation_id: string },
  db: Queryable = { query }): Promise<number> {
  const result = await db.query<{ turns: number }>(
    `select count(*)::int as turns from inbound_jobs where client_id = $1 and conversation_id = $2 and id <> $3
       and status = 'completed' and skip_reason is null and completed_at > now() - interval '1 hour'`,
    [job.client_id, job.conversation_id, job.id],
  );
  return result.rows[0]?.turns ?? 0;
}

export type CustomerTurn =
  | { kind: "limited"; turns: number }
  | { kind: "turn"; text: string; messageIds: string[]; edits: number };

/**
 * Decides how the worker should answer `job`: either a silent handover because
 * the sender reached the hourly turn cap, or one turn over this job's message
 * plus any later unclaimed messages in the same conversation. Re-running for
 * the same job (after a retry) returns the same absorbed messages.
 */
export async function prepareCustomerTurn(job: { id: string; client_id: string; conversation_id: string; message_id: string; sequence: string },
  options: { turnsPerHour?: number; maxMessages?: number } = {}): Promise<CustomerTurn> {
  const turns = await recentSenderTurns(job);
  if (turns >= (options.turnsPerHour ?? senderTurnsPerHour())) return { kind: "limited", turns };
  const maxMessages = Math.max(1, options.maxMessages ?? MAX_COALESCED_MESSAGES);
  return transaction(async (db) => {
    const anchor = await db.query<{ id: string; body: string; unsent: boolean; edits: number }>(
      "select id, body, metadata ? 'unsentAt' as unsent, coalesce((metadata->>'edits')::int, 0) as edits from messages where id = $1 and client_id = $2 and conversation_id = $3",
      [job.message_id, job.client_id, job.conversation_id],
    );
    if (!anchor.rows[0]) throw new Error("Inbound job message is missing.");
    const absorbed = await db.query<{ id: string; message_id: string; status: string; coalesced_into: string | null;
      attempt_count: number; body: string; unsent: boolean; edits: number; unsupported: string | null; paused: string | null }>(
      `select j.id, j.message_id, j.status, j.coalesced_into, j.attempt_count, m.body, m.metadata ? 'unsentAt' as unsent,
         coalesce((m.metadata->>'edits')::int, 0) as edits,
         m.metadata->>'unsupportedMediaType' as unsupported, m.metadata->>'aiPausedAtIngestion' as paused
       from inbound_jobs j join messages m on m.id = j.message_id and m.client_id = j.client_id
       where j.client_id = $1 and j.conversation_id = $2 and j.sequence > $3::bigint
         and (j.coalesced_into = $4 or (j.status = 'pending' and j.attempt_count = 0))
       order by j.sequence for update of j`,
      [job.client_id, job.conversation_id, job.sequence, job.id],
    );
    const included: typeof absorbed.rows = [];
    for (const row of absorbed.rows) {
      if (row.coalesced_into === job.id) { included.push(row); continue; }
      // Keep order: stop at the first message that needs its own handling.
      if (included.length + 1 >= maxMessages || row.unsupported || row.paused === "true") break;
      included.push(row);
    }
    const fresh = included.filter(row => row.coalesced_into !== job.id).map(row => row.id);
    if (fresh.length) {
      await db.query(
        `update inbound_jobs set status = 'skipped', skip_reason = 'coalesced', coalesced_into = $3, completed_at = now(),
           lease_expires_at = null, updated_at = now()
         where client_id = $1 and id = any($2::uuid[]) and status = 'pending' and attempt_count = 0`,
        [job.client_id, fresh, job.id],
      );
      logInfo("inbox.jobs_coalesced", { clientId: job.client_id, jobId: job.id, coalescedJobIds: fresh });
    }
    const answering = [{ ...anchor.rows[0], message_id: job.message_id }, ...included].filter(row => !row.unsent);
    return { kind: "turn", text: answering.map(row => row.body.trim()).filter(Boolean).join("\n"),
      messageIds: answering.map(row => row.message_id), edits: answering.reduce((sum, row) => sum + (row.edits ?? 0), 0) };
  });
}
