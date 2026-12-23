import { recordAuditLog } from "@/lib/audit";
import { transaction } from "@/lib/db";
import { liveBusinessUse, overFairShare, readAccountLimits } from "@/lib/llm/account-limits";
import { IMAGE_MODEL } from "@/lib/llm/image-model";
import { logInfo } from "@/lib/logger";
import { OPERATIONAL_FAILURE_REASON } from "./operational-handover";

/**
 * Picks chats back up after the AI provider was down or out of requests.
 *
 * Those messages were given to the owner only because Pronto couldn't process
 * them: nobody, and no rule, had decided they needed a person. So each one runs
 * again from the start, triage included, and anything the owner's rules send to
 * a person still goes to a person. Pronto never picks a chat back up when
 * - any other handover is open in it, or someone has claimed this one,
 * - the owner has replied since the message, or
 * - replies were paused since the message, or the message is too old.
 *
 * The handover stays open until the retry starts, so an owner can still take
 * the chat first. If the provider is still down, the chat goes back to the owner.
 */
export const OUTAGE_CODES = ["provider_cooldown", "rate_limited", "quota_exhausted", "timeout", "unavailable"];
const MAX_RESUMES = 3;
const BATCH = 3;
const CHECK_INTERVAL_MS = 60_000;
let lastRunAt = 0;

/** Oldest message worth answering late. PRONTO_OUTAGE_RESUME_MINUTES; 0 turns this off. */
export function outageResumeMinutes(env: Record<string, string | undefined> = process.env): number {
  const raw = env.PRONTO_OUTAGE_RESUME_MINUTES?.trim();
  if (!raw) return 120;
  return /^\d{1,4}$/.test(raw) ? Math.min(Number(raw), 720) : 0;
}

export async function resumeAfterOutage(options: { force?: boolean } = {}): Promise<number> {
  const minutes = outageResumeMinutes();
  if (!minutes || (!options.force && Date.now() - lastRunAt < CHECK_INTERVAL_MS)) return 0;
  lastRunAt = Date.now();
  const accounts = (await readAccountLimits()).filter((row) => row.model !== IMAGE_MODEL.model);
  if (accounts.some((row) => row.blockedUntil)) return 0;
  // A business still over its share would only be turned away again, using up its retries.
  const waiting: string[] = [];
  for (const row of accounts) {
    const live = await liveBusinessUse(row.provider, row.model);
    waiting.push(...live.filter((business) => overFairShare(row, live, business.clientId)).map((business) => business.clientId));
  }
  return transaction(async (db) => {
    const due = await db.query<{ id: string; client_id: string; conversation_id: string; message_id: string; sequence: string }>(
      `select j.id, j.client_id, j.conversation_id, j.message_id, j.sequence from inbound_jobs j
       join messages m on m.id = j.message_id and m.client_id = j.client_id
       join conversations c on c.id = j.conversation_id and c.client_id = j.client_id
       join channels ch on ch.id = j.channel_id and ch.client_id = j.client_id
       join private_pilot_settings p on p.client_id = j.client_id
       join selfserve_settings s on s.client_id = j.client_id and s.enabled
       cross join lateral (select coalesce((m.metadata->>'providerOccurredAt')::timestamptz, m.created_at) at,
         coalesce((m.metadata->>'outageResumes')::int, 0) resumes) sent
       where j.status = 'dead' and j.failure_code = any($1::text[]) and j.client_id <> all($6::uuid[])
         and sent.at > now() - make_interval(mins => $2::int)
         and sent.resumes < $3 and j.updated_at < now() - make_interval(mins => 5 * (2 ^ sent.resumes)::int)
         and c.status = 'escalated' and c.deleted_at is null
         and ch.kind = 'instagram' and ch.status = 'active' and ch.settings->>'privatePilot' = 'true'
         and not p.paused and p.updated_at <= j.created_at
         and exists (select 1 from escalations e where e.client_id = j.client_id and e.message_id = j.message_id
           and e.reason_code = $4 and e.status = 'open' and e.assigned_to_user_id is null)
         and not exists (select 1 from escalations e where e.client_id = j.client_id and e.conversation_id = j.conversation_id
           and e.status in ('open', 'claimed') and not (e.message_id = j.message_id and e.reason_code = $4 and e.status = 'open'))
         and not exists (select 1 from messages o where o.client_id = j.client_id and o.conversation_id = j.conversation_id
           and o.sender_role = 'operator' and o.created_at >= m.created_at)
         and not exists (select 1 from selfserve_owner_replies r where r.client_id = j.client_id and r.channel_id = j.channel_id
           and r.external_thread_id = c.external_thread_id and r.occurred_at >= sent.at)
         and not exists (select 1 from provider_cooldowns pc where pc.client_id = j.client_id and pc.retry_after > now())
       order by sent.at, j.sequence limit $5 for update of j, c skip locked`,
      [OUTAGE_CODES, minutes, MAX_RESUMES, OPERATIONAL_FAILURE_REASON, BATCH, waiting]);
    for (const job of due.rows) {
      await db.query(
        `update messages set metadata = metadata || jsonb_build_object('outageResumes', coalesce((metadata->>'outageResumes')::int, 0) + 1)
         where client_id = $1 and id = $2`, [job.client_id, job.message_id]);
      // Two attempts are enough to tell whether the provider is back.
      await db.query(
        `update inbound_jobs set status = 'pending', attempt_count = 3, available_at = now(), lease_expires_at = null,
           completed_at = null, updated_at = now() where client_id = $1 and id = $2`, [job.client_id, job.id]);
      // Messages sent while the chat waited were stored but skipped. They run too, under the normal rules.
      await db.query(
        `with waiting as (
           update inbound_jobs set status = 'pending', attempt_count = 0, available_at = now(), completed_at = null, updated_at = now()
           where client_id = $1 and conversation_id = $2 and sequence > $3::bigint and status in ('skipped', 'pending') and skip_reason is null
           returning message_id)
         update messages set metadata = metadata || '{"aiPausedAtIngestion": false}'
         where client_id = $1 and id in (select message_id from waiting)`,
        [job.client_id, job.conversation_id, job.sequence]);
      await recordAuditLog({ clientId: job.client_id, actorUserId: null, action: "conversation.resumed_after_outage",
        targetType: "conversation", targetId: job.conversation_id, metadata: { messageId: job.message_id } }, db);
      logInfo("inbox.resumed_after_outage", { clientId: job.client_id, conversationId: job.conversation_id, jobId: job.id });
    }
    return due.rows.length;
  });
}
