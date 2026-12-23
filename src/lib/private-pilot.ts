import { defaultHandoverRules } from "@/lib/self-serve/catalog";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { query, transaction, type Queryable } from "@/lib/db";
import { recordAuditLog } from "@/lib/audit";
import { privatePilotEnabled, requirePrivatePilot } from "@/lib/pilot-policy";
import type { AiExecutionProfile } from "@/lib/llm/execution-mode";
import { LlmConfigurationError } from "@/lib/llm/errors";
import { requireStaffCapability } from "@/lib/staff-permissions";
import { logWarn } from "@/lib/logger";

export type PilotSettings = { client_id: string; paused: boolean; version: string;
  response_provider: "groq"; response_model: string; daily_call_limit: number; daily_token_limit: string;
  owner_chat_first: boolean; owner_chat_until: Date | null };

/** Who a model call serves. Owner work may only use a share of the daily allowance. */
export type PilotModelPurpose = "customer_reply" | "owner_work";

export class PilotModelAllowanceError extends LlmConfigurationError {
  constructor(public readonly resetAt: Date | null, public readonly purpose: PilotModelPurpose = "customer_reply") {
    super("groq", resetAt ? "The workspace daily model allowance has been reached." : "The request exceeds the workspace daily model allowance.");
    this.name = "PilotModelAllowanceError";
  }
}

/**
 * Owner work refused because the provider account all businesses share is low,
 * not because of this workspace's own limit: raising that limit won't help.
 */
export class ProviderAccountReserveError extends PilotModelAllowanceError {
  constructor(resetAt: Date) { super(resetAt, "owner_work"); }
}

/** Fraction of the daily call/token limits that owner work may use (default 0.4). */
export function pilotOwnerWorkShare(): number {
  const value = Number(process.env.PRONTO_PILOT_OWNER_WORK_SHARE);
  return Number.isFinite(value) && value > 0 && value <= 1 ? value : 0.4;
}

/** Daily limits for one purpose. Customer replies may use the full allowance. */
export function pilotAllowanceLimits(settings: Pick<PilotSettings, "daily_call_limit" | "daily_token_limit">,
  purpose: PilotModelPurpose, share = pilotOwnerWorkShare()) {
  const calls = Number(settings.daily_call_limit), tokens = Number(settings.daily_token_limit);
  if (purpose === "customer_reply") return { calls, tokens };
  return { calls: Math.max(1, Math.floor(calls * share)), tokens: Math.max(1, Math.floor(tokens * share)) };
}
export async function pilotSettings(clientId: string, db: Queryable = { query }, lock = false): Promise<PilotSettings | null> {
  if (!privatePilotEnabled()) return null;
  return (await db.query<PilotSettings>(`select * from private_pilot_settings where client_id=$1${lock ? " for share" : ""}`, [clientId])).rows[0] ?? null;
}
export async function configurePrivatePilot(actor: SessionUser, input: unknown, connection?: Queryable) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw new Error("Operator access is required.");
  const data = z.object({ clientId: z.uuid(), dailyCallLimit: z.number().int().min(1).max(10000),
    dailyTokenLimit: z.number().int().min(1000).max(100000000) }).parse(input);
  const save = async (db: Queryable) => {
    // Provisioning needs paused channels. Once a workspace is set up, an
    // operator may still change its daily allowances while Instagram is live.
    const existing = await db.query("select 1 from private_pilot_settings where client_id=$1", [data.clientId]);
    const channels = existing.rowCount ? { rowCount: 0 }
      : await db.query("select id from channels where client_id=$1 and status='active'", [data.clientId]);
    if (channels.rowCount) throw new Error("Pause existing customer channels before provisioning the private pilot.");
    await db.query(`insert into private_pilot_settings(client_id,daily_call_limit,daily_token_limit) values($1,$2,$3)
      on conflict(client_id) do update set daily_call_limit=$2,daily_token_limit=$3,updated_at=now()`, [data.clientId, data.dailyCallLimit, data.dailyTokenLimit]);
    await recordAuditLog({ clientId: data.clientId, actorUserId: actor.userId, action: "pilot.configured", targetType: "client", targetId: data.clientId,
      metadata: { dailyCallLimit: data.dailyCallLimit, dailyTokenLimit: data.dailyTokenLimit } }, db);
  };
  return connection ? save(connection) : transaction(save);
}
export async function pilotExecutionProfile(clientId: string): Promise<AiExecutionProfile | null> {
  const settings = await pilotSettings(clientId);
  if (!settings) return null;
  if (process.env.NODE_ENV === "production") {
    const { assertPrivatePilotEnvironment } = await import("@/lib/private-pilot-health");
    await assertPrivatePilotEnvironment();
  }
  if (process.env.PRONTO_PILOT_INFERENCE_APPROVED !== "1")
    throw new LlmConfigurationError("groq", "Approve the private pilot provider configuration before inference.");
  return { mode: "real", provider: settings.response_provider, model: settings.response_model,
    embeddingProvider: "none", embeddingModel: "none", retrievalMode: "local_text", privatePilotClientId: clientId, pilotVersion: settings.version };
}
export async function reservePilotModelCall(clientId: string, tokens: number, purpose: PilotModelPurpose): Promise<void> {
  if (!privatePilotEnabled()) return;
  await transaction(async db => {
    const settings = await pilotSettings(clientId, db, true); if (!settings) return;
    const reserved = Math.max(1, Math.ceil(tokens));
    if (!Number.isSafeInteger(reserved)) throw new LlmConfigurationError("groq", "Invalid pilot token reservation.");
    const owner = pilotAllowanceLimits(settings, "owner_work");
    if (reserved > Number(settings.daily_token_limit) || (purpose === "owner_work" && reserved > owner.tokens)) {
      logWarn("pilot.allowance_request_too_large", { clientId, purpose, reservedTokens: reserved,
        dailyTokenLimit: Number(settings.daily_token_limit), ownerTokenLimit: owner.tokens });
      throw new PilotModelAllowanceError(null, purpose);
    }
    const day = "(now() at time zone 'UTC')::date";
    await db.query(`insert into private_pilot_usage(client_id,day) values($1,${day}) on conflict do nothing`, [clientId]);
    // Totals include both purposes. Owner work is additionally bounded by its
    // own share so customer replies always keep the remainder of the day.
    const ownerWork = purpose === "owner_work";
    const updated = await db.query(`update private_pilot_usage set calls=calls+1,reserved_tokens=reserved_tokens+$2,
        owner_calls=owner_calls+case when $5 then 1 else 0 end,
        owner_reserved_tokens=owner_reserved_tokens+case when $5 then $2 else 0 end
      where client_id=$1 and day=${day} and calls<$3 and reserved_tokens+$2<=$4
        and (not $5 or (owner_calls<$6 and owner_reserved_tokens+$2<=$7)) returning calls`,
      [clientId, reserved, settings.daily_call_limit, settings.daily_token_limit, ownerWork, owner.calls, owner.tokens]);
    if (!updated.rowCount) {
      // Say which limit ran out, so an operator can tell whether to raise the
      // workspace allowance (Businesses > workspace > usage) or wait for reset.
      const used = (await db.query<{ calls: number; reserved_tokens: string; owner_calls: number; owner_reserved_tokens: string }>(
        `select calls,reserved_tokens,owner_calls,owner_reserved_tokens from private_pilot_usage where client_id=$1 and day=${day}`,
        [clientId])).rows[0];
      logWarn("pilot.allowance_reached", { clientId, purpose, reservedTokens: reserved,
        calls: used?.calls ?? null, dailyCallLimit: settings.daily_call_limit,
        tokens: used ? Number(used.reserved_tokens) : null, dailyTokenLimit: Number(settings.daily_token_limit),
        ownerCalls: used?.owner_calls ?? null, ownerCallLimit: owner.calls,
        ownerTokens: used ? Number(used.owner_reserved_tokens) : null, ownerTokenLimit: owner.tokens });
      const { rows: [{ reset_at }] } = await db.query<{ reset_at: Date }>(
        `select ((${day} + 1)::timestamp at time zone 'UTC') as reset_at`,
      );
      throw new PilotModelAllowanceError(reset_at, purpose);
    }
  });
}
export async function setPilotPaused(actor: SessionUser, clientId: string, paused: boolean) {
  requirePrivatePilot();
  z.uuid().parse(clientId);
  await requireStaffCapability(actor, clientId, "channel.activate");
  await transaction(async db => {
    const settings = (await db.query<PilotSettings>("select * from private_pilot_settings where client_id=$1 for update", [clientId])).rows[0];
    if (!settings) throw new Error("Private workspace not configured.");
    if (settings.paused === paused) return;
    if (!paused) {
      if (!await pilotExecutionProfile(clientId)) throw new Error("Configure inference first.");
      const active = await db.query<{ automatic: boolean }>("select settings->>'activation'='automatic' automatic from channels where client_id=$1 and status='active' and kind='instagram'", [clientId]);
      if (!active.rowCount) throw new Error("Connect Instagram before starting replies.");
      // The handover rules every workspace starts with can't answer anything.
      if (active.rows.some(row => row.automatic)) {
        const own = await db.query(`select r.id from selfserve_rules r join selfserve_sources s on s.client_id=r.client_id and s.id=r.source_id
          where r.client_id=$1 and r.checked and r.deleted_at is null and s.deleted_at is null and r.text<>all($2::text[]) limit 1`, [clientId, defaultHandoverRules]);
        if (!own.rowCount) throw new Error("Add at least one business rule, such as your opening hours, before starting replies.");
        await db.query("update clients set status='live',updated_at=now() where id=$1 and status<>'live'", [clientId]);
      }
    }
    await db.query("update private_pilot_settings set paused=$2,version=version+1,updated_at=now() where client_id=$1", [clientId, paused]);
    await db.query("update inbound_jobs set status='skipped',updated_at=now() where client_id=$1 and status in ('pending','failed')", [clientId]);
    await db.query("update outbound_messages set status='suppressed',last_error='Workspace reply state changed',updated_at=now() where client_id=$1 and status in ('pending','failed')", [clientId]);
    await recordAuditLog({ clientId, actorUserId: actor.userId, action: paused ? "pilot.paused" : "pilot.resumed", targetType: "client", targetId: clientId }, db);
  });
}

// Owner chat first. While an owner is in a Pronto AI turn, that business's
// customer reply jobs are not claimed (see claimInboundJob), so the owner gets
// the shared model rate limit first. The hold is a short lease, renewed per
// turn; jobs older than three minutes ignore it. Best-effort: a failure here
// never blocks the owner's chat.
export async function holdCustomerReplies(clientId: string, seconds = 60) {
  if (!privatePilotEnabled()) return;
  await query(`update private_pilot_settings set owner_chat_until=greatest(coalesce(owner_chat_until,now()),now()+make_interval(secs => $2::int))
    where client_id=$1 and owner_chat_first`, [clientId, seconds]).catch(error => logWarn("pilot.owner_hold_failed", { clientId, error }));
}
export async function releaseCustomerReplies(clientId: string, graceSeconds = 5) {
  if (!privatePilotEnabled()) return;
  await query(`update private_pilot_settings set owner_chat_until=least(owner_chat_until,now()+make_interval(secs => $2::int))
    where client_id=$1 and owner_chat_until is not null`, [clientId, graceSeconds]).catch(error => logWarn("pilot.owner_release_failed", { clientId, error }));
}
export async function setOwnerChatFirst(actor: SessionUser, clientId: string, enabled: boolean) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw new Error("Operator access is required.");
  z.uuid().parse(clientId);
  await transaction(async db => {
    const updated = await db.query(`update private_pilot_settings set owner_chat_first=$2,
      owner_chat_until=case when $2 then owner_chat_until end,updated_at=now() where client_id=$1 and owner_chat_first<>$2`, [clientId, enabled]);
    if (updated.rowCount) await recordAuditLog({ clientId, actorUserId: actor.userId,
      action: enabled ? "pilot.owner_chat_first_enabled" : "pilot.owner_chat_first_disabled", targetType: "client", targetId: clientId }, db);
  });
}

export async function assertPilotActivation(db: Queryable, clientId: string, settings: Record<string, unknown>) {
  if (settings.privatePilot !== true) return;
  requirePrivatePilot();
  if (settings.connectionState !== "connected" || !await pilotExecutionProfile(clientId)) throw new Error("Confirm the private Instagram connection and inference configuration before activation.");
  const ready = await db.query(`select s.client_id from selfserve_settings s where s.client_id=$1 and s.enabled=true
    and exists(select 1 from selfserve_rules r join selfserve_sources source on source.client_id=r.client_id and source.id=r.source_id
      where r.client_id=$1 and r.checked=true and r.deleted_at is null and source.deleted_at is null
      and not exists(select 1 from selfserve_conflicts c where c.client_id=$1 and c.status='open' and (c.rule_a=r.id or c.rule_b=r.id)))`, [clientId]);
  if (!ready.rowCount) throw new Error("Prepare the self-serve workspace and checked business rules before activation.");
}
