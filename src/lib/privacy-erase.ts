import { createHmac } from "node:crypto";
import { z } from "zod";
import { query, transaction, type Queryable } from "@/lib/db";
import { recordAuditLog } from "@/lib/audit";
import { protectedDemoDeployment } from "@/lib/deployment-profile";
import { logInfo, logWarn, redactErrorMessage } from "@/lib/logger";

// Customer erasure for privacy requests (PDPA / Meta data deletion) and the
// optional retention sweep. Everything tied to one customer's conversations is
// deleted in one transaction. Billing usage rows survive but are detached and
// stripped of message references. The only record kept is an audit entry with
// a keyed hash of the identifier and row counts: no names, handles or text.

export class CustomerEraseError extends Error {}

export const CUSTOMER_ERASE_CHANNEL_KINDS = [
  "instagram",
  "whatsapp",
  "messenger",
  "telegram",
  "email",
  "console",
] as const;

const REDACTED_AUDIT_METADATA = { redacted: "customer_erased" };
// Usage metadata keys that point back to a customer message or provider log.
const USAGE_REFERENCE_KEYS = [
  "customerMessageId",
  "providerResponseId",
  "requestId",
  "conversationId",
  "messageId",
];

const eraseInputSchema = z.object({
  clientId: z.uuid(),
  channelId: z.uuid().optional(),
  channelKind: z.enum(CUSTOMER_ERASE_CHANNEL_KINDS).optional(),
  externalThreadId: z.string().trim().min(1).max(512).optional(),
  customerHandle: z.string().trim().min(1).max(320).optional(),
  confirm: z.string().max(1100).optional(),
  dryRun: z.boolean().optional(),
});

export type CustomerEraseRequest = {
  clientId: string;
  channelId?: string;
  channelKind?: (typeof CUSTOMER_ERASE_CHANNEL_KINDS)[number];
  identifierKind: "external_thread_id" | "customer_handle";
  identifier: string;
  dryRun: boolean;
};

export function customerEraseConfirmation(identifier: string): string {
  return `ERASE ${identifier.trim()}`;
}

/** Validates operator input. Throws CustomerEraseError with a safe message. */
export function parseCustomerEraseInput(input: unknown): CustomerEraseRequest {
  const parsed = eraseInputSchema.safeParse(input);
  if (!parsed.success)
    throw new CustomerEraseError(
      "Invalid erase request. Provide clientId, channelId or channelKind, and externalThreadId or customerHandle.",
    );
  const data = parsed.data;
  if (Boolean(data.channelId) === Boolean(data.channelKind))
    throw new CustomerEraseError("Provide exactly one of channelId or channelKind.");
  if (Boolean(data.externalThreadId) === Boolean(data.customerHandle))
    throw new CustomerEraseError(
      "Provide exactly one of externalThreadId or customerHandle.",
    );
  const identifierKind = data.externalThreadId ? "external_thread_id" : "customer_handle";
  const identifier = (data.externalThreadId ?? data.customerHandle)!;
  const dryRun = data.dryRun === true;
  if (!dryRun && data.confirm !== customerEraseConfirmation(identifier))
    throw new CustomerEraseError(
      'Type confirm as "ERASE " followed by the exact identifier, or set dryRun to preview counts.',
    );
  return {
    clientId: data.clientId,
    channelId: data.channelId,
    channelKind: data.channelKind,
    identifierKind,
    identifier,
    dryRun,
  };
}

function erasureHashKey(): string {
  const secret = process.env.AUTH_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === "production")
    throw new Error("Customer erasure requires server authentication configuration.");
  return "pronto-local-customer-erasure-hash-key";
}

function normalizeHandle(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

/**
 * Keyed (HMAC-SHA256) hash of a customer identifier. The same request can be
 * matched against the audit trail later without storing the identifier itself.
 */
export function customerIdentifierHash(
  clientId: string,
  identifierKind: CustomerEraseRequest["identifierKind"],
  identifier: string,
): string {
  const normalized =
    identifierKind === "customer_handle" ? normalizeHandle(identifier) : identifier.trim();
  return createHmac("sha256", erasureHashKey())
    .update(["pronto:customer-erasure:v1", clientId, identifierKind, normalized].join("\n"))
    .digest("hex");
}

export type EraseCounts = {
  conversations: number;
  messages: number;
  inbound_jobs: number;
  outbound_messages: number;
  escalations: number;
  staff_notification_jobs: number;
  selfserve_alert_deliveries: number;
  agent_traces: number;
  csat_responses: number;
  knowledge_review_items: number;
  business_support_notes: number;
  customer_demo_sessions: number;
  selfserve_owner_replies: number;
  metric_events: number;
  error_events: number;
  client_insight_snapshots: number;
  email_suppressions: number;
  agent_usage_events_detached: number;
  audit_logs_redacted: number;
};

export function emptyEraseCounts(): EraseCounts {
  return {
    conversations: 0,
    messages: 0,
    inbound_jobs: 0,
    outbound_messages: 0,
    escalations: 0,
    staff_notification_jobs: 0,
    selfserve_alert_deliveries: 0,
    agent_traces: 0,
    csat_responses: 0,
    knowledge_review_items: 0,
    business_support_notes: 0,
    customer_demo_sessions: 0,
    selfserve_owner_replies: 0,
    metric_events: 0,
    error_events: 0,
    client_insight_snapshots: 0,
    email_suppressions: 0,
    agent_usage_events_detached: 0,
    audit_logs_redacted: 0,
  };
}

type ThreadRef = { channelId: string; threadId: string };

/**
 * Removes every row tied to the given conversations of one business. Callers
 * must hold row locks on the conversations. Thread-keyed rows without a
 * conversation reference (owner-reply markers, orphan outbound rows) are
 * matched by (channel, thread); `threadRowsBefore` limits those to older rows
 * so a retention sweep never touches a newer conversation on the same thread.
 */
export async function eraseConversationData(
  db: Queryable,
  input: {
    clientId: string;
    conversationIds: string[];
    threads: ThreadRef[];
    emailAddresses?: string[];
    threadRowsBefore?: Date;
  },
): Promise<EraseCounts> {
  const counts = emptyEraseCounts();
  const { clientId, conversationIds } = input;
  const threadChannels = input.threads.map((thread) => thread.channelId);
  const threadIds = input.threads.map((thread) => thread.threadId);
  const before = input.threadRowsBefore ?? null;
  const ids = async (sql: string, values: unknown[]) =>
    (await db.query<{ id: string }>(sql, values)).rows.map((row) => row.id);
  const count = async (sql: string, values: unknown[]) => (await db.query(sql, values)).rowCount ?? 0;

  const escalationIds = await ids(
    "select id from escalations where client_id=$1 and conversation_id=any($2::uuid[])",
    [clientId, conversationIds],
  );
  const messageIds = await ids(
    "select id from messages where client_id=$1 and conversation_id=any($2::uuid[])",
    [clientId, conversationIds],
  );
  const inboundJobIds = await ids(
    "select id from inbound_jobs where client_id=$1 and conversation_id=any($2::uuid[])",
    [clientId, conversationIds],
  );
  const outboundIds = await ids(
    `select id from outbound_messages where client_id=$1 and (conversation_id=any($2::uuid[]) or escalation_id=any($3::uuid[])
      or (conversation_id is null and ($6::timestamptz is null or created_at<$6)
        and (channel_id,external_thread_id) in (select * from unnest($4::uuid[],$5::text[]))))`,
    [clientId, conversationIds, escalationIds, threadChannels, threadIds, before],
  );
  const everyId = [...conversationIds, ...escalationIds, ...messageIds, ...inboundJobIds, ...outboundIds];

  // Billing/usage aggregates survive; their link to the customer does not.
  counts.agent_usage_events_detached = await count(
    `update agent_usage_events set conversation_id=null,message_id=null,metadata=metadata-$4::text[]
     where client_id=$1 and (conversation_id=any($2::uuid[]) or message_id=any($3::uuid[])
       or metadata->>'customerMessageId'=any($3::text[]))`,
    [clientId, conversationIds, messageIds, USAGE_REFERENCE_KEYS],
  );
  counts.error_events = await count(
    `delete from error_events where (client_id=$1 or client_id is null) and (
       metadata->>'conversationId'=any($2::text[]) or metadata->>'escalationId'=any($2::text[])
       or metadata->>'messageId'=any($2::text[]) or metadata->>'outboundMessageId'=any($2::text[])
       or metadata->>'inboundJobId'=any($2::text[]) or metadata->>'jobId'=any($2::text[]))`,
    [clientId, everyId],
  );
  counts.metric_events = await count(
    `delete from metric_events where client_id=$1 and (metadata->>'conversationId'=any($2::text[])
       or metadata->>'escalationId'=any($2::text[]) or metadata->>'messageId'=any($2::text[]))`,
    [clientId, everyId],
  );
  // Insight snapshots embed per-conversation interpretations and evidence IDs.
  counts.client_insight_snapshots = await count(
    `delete from client_insight_snapshots s where s.client_id=$1 and s.payload is not null
       and exists (select 1 from unnest($2::text[]) c(id) where strpos(s.payload::text,c.id)>0)`,
    [clientId, conversationIds],
  );
  // Audit rows stay for accountability; free-text metadata (e.g. support
  // reasons, reply details) about this customer is replaced with a marker.
  counts.audit_logs_redacted = await count(
    `update audit_logs set metadata=$3::jsonb where client_id=$1 and metadata<>'{}'::jsonb and metadata<>$3::jsonb
       and (target_id=any($2::uuid[]) or metadata->>'conversationId'=any($2::text[]) or metadata->>'escalationId'=any($2::text[]))`,
    [clientId, everyId, REDACTED_AUDIT_METADATA],
  );
  counts.staff_notification_jobs = await count(
    "delete from staff_notification_jobs where client_id=$1 and escalation_id=any($2::uuid[])",
    [clientId, escalationIds],
  );
  counts.selfserve_alert_deliveries = await count(
    "delete from selfserve_alert_deliveries where client_id=$1 and escalation_id=any($2::uuid[])",
    [clientId, escalationIds],
  );
  counts.outbound_messages = await count(
    "delete from outbound_messages where client_id=$1 and id=any($2::uuid[])",
    [clientId, outboundIds],
  );
  for (const table of [
    "knowledge_review_items",
    "agent_traces",
    "csat_responses",
    "business_support_notes",
    "customer_demo_sessions",
    "inbound_jobs",
  ] as const) {
    counts[table] = await count(
      `delete from ${table} where client_id=$1 and conversation_id=any($2::uuid[])`,
      [clientId, conversationIds],
    );
  }
  counts.escalations = await count(
    "delete from escalations where client_id=$1 and id=any($2::uuid[])",
    [clientId, escalationIds],
  );
  counts.messages = await count(
    "delete from messages where client_id=$1 and conversation_id=any($2::uuid[])",
    [clientId, conversationIds],
  );
  counts.selfserve_owner_replies = await count(
    `delete from selfserve_owner_replies where client_id=$1 and ($4::timestamptz is null or occurred_at<$4)
       and (channel_id,external_thread_id) in (select * from unnest($2::uuid[],$3::text[]))`,
    [clientId, threadChannels, threadIds, before],
  );
  if (input.emailAddresses?.length)
    counts.email_suppressions = await count(
      "delete from email_suppressions where client_id=$1 and lower(email_address)=any($2::text[])",
      [clientId, input.emailAddresses.map((address) => address.toLowerCase())],
    );
  counts.conversations = await count(
    "delete from conversations where client_id=$1 and id=any($2::uuid[])",
    [clientId, conversationIds],
  );
  return counts;
}

export type CustomerEraseResult = {
  dryRun: boolean;
  identifierHash: string;
  channelIds: string[];
  counts: EraseCounts;
};

class DryRunRollback extends Error {
  constructor(readonly result: CustomerEraseResult) {
    super("dry run");
  }
}

/**
 * Operator-triggered erasure of one customer's data in one business. Callers
 * must already have verified the operator role. Dry runs report exact counts
 * from a rolled-back transaction.
 */
export async function eraseCustomer(
  actor: { userId: string },
  rawInput: unknown,
): Promise<CustomerEraseResult> {
  if (protectedDemoDeployment())
    throw new CustomerEraseError("Customer erasure is disabled on the protected public demo.");
  const input = parseCustomerEraseInput(rawInput);
  const identifierHash = customerIdentifierHash(input.clientId, input.identifierKind, input.identifier);
  try {
    return await transaction(async (db) => {
      const client = await db.query("select id from clients where id=$1 for share", [input.clientId]);
      if (!client.rowCount) throw new CustomerEraseError("Business not found.");
      const channels = await db.query<{ id: string; kind: string }>(
        "select id,kind::text from channels where client_id=$1 and ($2::uuid is null or id=$2) and ($3::text is null or kind::text=$3)",
        [input.clientId, input.channelId ?? null, input.channelKind ?? null],
      );
      if (!channels.rowCount) throw new CustomerEraseError("No matching channel in this business.");
      const channelIds = channels.rows.map((row) => row.id);
      const handle = input.identifierKind === "customer_handle" ? normalizeHandle(input.identifier) : null;
      const conversations = await db.query<{
        id: string;
        channel_id: string;
        external_thread_id: string;
        customer_handle: string | null;
        kind: string;
      }>(
        `select c.id,c.channel_id,c.external_thread_id,c.customer_handle,ch.kind::text kind
         from conversations c join channels ch on ch.id=c.channel_id and ch.client_id=c.client_id
         where c.client_id=$1 and c.channel_id=any($2::uuid[]) and (
           ($3::text is not null and c.external_thread_id=$3)
           or ($4::text is not null and (lower(c.customer_handle) in ($4,'@'||$4)
             or lower(c.instagram_profile->>'username')=$4)))
         order by c.id for update of c`,
        [input.clientId, channelIds, input.identifierKind === "external_thread_id" ? input.identifier : null, handle],
      );
      const threads = new Map<string, ThreadRef>();
      for (const row of conversations.rows)
        threads.set(`${row.channel_id}\n${row.external_thread_id}`, { channelId: row.channel_id, threadId: row.external_thread_id });
      if (input.identifierKind === "external_thread_id")
        for (const channelId of channelIds)
          threads.set(`${channelId}\n${input.identifier}`, { channelId, threadId: input.identifier });
      const emailAddresses = conversations.rows
        .filter((row) => row.kind === "email" && row.customer_handle)
        .map((row) => row.customer_handle!);
      const counts = await eraseConversationData(db, {
        clientId: input.clientId,
        conversationIds: conversations.rows.map((row) => row.id),
        threads: [...threads.values()],
        emailAddresses,
      });
      const result: CustomerEraseResult = { dryRun: input.dryRun, identifierHash, channelIds, counts };
      if (input.dryRun) throw new DryRunRollback(result);
      await recordAuditLog(
        {
          clientId: input.clientId,
          actorUserId: actor.userId,
          action: "customer.erased",
          targetType: "customer_erasure",
          metadata: {
            trigger: "operator",
            identifierKind: input.identifierKind,
            identifierHash,
            channelKind: input.channelKind ?? channels.rows[0].kind,
            channelIds,
            counts,
          },
        },
        db,
      );
      return result;
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
    await recordAuditLog({
      clientId: input.clientId,
      actorUserId: actor.userId,
      action: "customer.erase_previewed",
      targetType: "customer_erasure",
      metadata: {
        identifierKind: input.identifierKind,
        identifierHash,
        conversations: error.result.counts.conversations,
      },
    });
    return error.result;
  }
}

// ---------------------------------------------------------------------------
// Retention sweep

const RETENTION_LOCK_NAME = "privacy-retention-sweep";

export const DEFAULT_RETENTION_DAYS = 180;

/**
 * The period for businesses that haven't chosen one: PRONTO_RETENTION_DAYS, or
 * 180 days when unset. 0 switches automatic deletion off for every business,
 * and so does a value that can't be read, rather than deleting on a typo.
 */
export function retentionDays(
  env: Record<string, string | undefined> = process.env,
): number | null {
  const raw = env.PRONTO_RETENTION_DAYS?.trim();
  if (!raw) return DEFAULT_RETENTION_DAYS;
  if (Number(raw) === 0) return null;
  if (!/^\d{1,5}$/.test(raw)) {
    logWarn("privacy.retention_invalid_setting", {});
    return null;
  }
  return Number(raw);
}

export type RetentionSweepResult =
  | { status: "disabled" | "throttled" | "failed" }
  | { status: "completed"; retentionDays: number; cutoff: string; conversations: number; batches: number };

/**
 * Erases conversations whose last activity is older than their business keeps
 * chats (see chat-retention.ts), or the default period. A changed period waits
 * 24 hours before it deletes anything, so a mistake can be put right.
 * Runs at most once per `intervalMs` across all worker processes (claimed via
 * a named row in worker_heartbeats), in bounded batches, each its own
 * transaction, audited in aggregate per business. Never throws.
 */
export async function runRetentionSweep(
  options: { now?: Date; batchSize?: number; maxBatches?: number; intervalMs?: number } = {},
): Promise<RetentionSweepResult> {
  const days = retentionDays();
  if (!days || protectedDemoDeployment()) return { status: "disabled" };
  const now = options.now ?? new Date();
  const batchSize = Math.min(Math.max(options.batchSize ?? 50, 1), 500);
  const maxBatches = Math.min(Math.max(options.maxBatches ?? 20, 1), 1000);
  const intervalMs = Math.max(options.intervalMs ?? 3_600_000, 0);
  try {
    const claimed = await query(
      `insert into worker_heartbeats(name,updated_at) values($1,$2) on conflict(name) do update set updated_at=excluded.updated_at
       where worker_heartbeats.updated_at<=$2::timestamptz-($3::bigint*interval '1 millisecond') returning name`,
      [RETENTION_LOCK_NAME, now, intervalMs],
    );
    if (!claimed.rowCount) return { status: "throttled" };
    const cutoffFor = (kept: number) => new Date(now.getTime() - kept * 86_400_000);
    const cutoff = cutoffFor(days);
    let erased = 0;
    let batches = 0;
    while (batches < maxBatches) {
      const batch = await transaction(async (db) => {
        // Skip conversations with in-flight work; a later sweep retries them.
        const due = await db.query<{
          id: string;
          client_id: string;
          channel_id: string;
          external_thread_id: string;
          days: number;
        }>(
          `select c.id,c.client_id,c.channel_id,c.external_thread_id,coalesce(r.days,$1::int) days from conversations c
           left join chat_retention_settings r on r.client_id=c.client_id
           where greatest(c.last_message_at,c.created_at)<$3::timestamptz-make_interval(days=>coalesce(r.days,$1::int))
             and (r.updated_at is null or r.updated_at<$3::timestamptz-interval '24 hours')
             and not exists(select 1 from inbound_jobs j where j.conversation_id=c.id and j.status in ('pending','processing'))
             and not exists(select 1 from outbound_messages o where o.conversation_id=c.id and o.status in ('pending','sending'))
           order by c.last_message_at,c.id limit $2 for update of c skip locked`,
          [days, batchSize, now],
        );
        const byClient = new Map<string, typeof due.rows>();
        for (const row of due.rows) byClient.set(row.client_id, [...(byClient.get(row.client_id) ?? []), row]);
        for (const [clientId, rows] of byClient) {
          const counts = await eraseConversationData(db, {
            clientId,
            conversationIds: rows.map((row) => row.id),
            threads: rows.map((row) => ({ channelId: row.channel_id, threadId: row.external_thread_id })),
            threadRowsBefore: cutoffFor(rows[0].days),
          });
          await recordAuditLog(
            {
              clientId,
              actorUserId: null,
              action: "customer.retention_erased",
              targetType: "customer_erasure",
              metadata: { trigger: "retention", retentionDays: rows[0].days, cutoff: cutoffFor(rows[0].days).toISOString(), counts },
            },
            db,
          );
        }
        return due.rows.length;
      });
      batches += 1;
      erased += batch;
      if (batch < batchSize) break;
    }
    if (erased) logInfo("privacy.retention_swept", { retentionDays: days, conversations: erased, batches });
    return { status: "completed", retentionDays: days, cutoff: cutoff.toISOString(), conversations: erased, batches };
  } catch (error) {
    logWarn("privacy.retention_failed", { error: redactErrorMessage(error) });
    return { status: "failed" };
  }
}
