import { query } from "@/lib/db";
import { logWarn } from "@/lib/logger";
import { currentTurnPurpose } from "@/lib/agent/turn-budget";
import { ProviderCooldownError } from "@/lib/agent/processing-error";
import { ProviderAccountReserveError } from "@/lib/private-pilot";
import { providerRetryAfter } from "@/lib/llm/errors";
import { withSystemContext } from "@/lib/tenant-context";

// Groq's daily request limit covers the whole account: every business, both
// workers and local live runs. Our own counters can't see all of that, so this
// keeps the figure Groq reports on each response and uses it to
// - stop calling once the account is used up, for every business at once, and
// - keep the last part of the day's requests for customer replies, and
// - keep part of the day for each live business, so one busy business can't
//   use up every other one's replies.
// Everything here is best-effort: if the figure can't be read or saved, the
// call goes ahead and Groq has the final say.

/** Share of the account's daily requests that owner work must leave for customers. */
export const CUSTOMER_RESERVE_SHARE = 0.3;
/** Share of the account's daily requests split evenly between live businesses and kept for them. */
export const GUARANTEED_SHARE = 0.5;
/** How long a message waits before trying again when its business is over its share. */
const SHARE_WAIT_SECONDS = 300;
/** The limit rolls over 24 hours, so an old figure understates what is left. */
const FRESH_MINUTES = 15;
/** Shorter waits are the per-minute limit, which each caller already handles. */
const LONG_WAIT_SECONDS = 60;

export type AccountLimit = {
  provider: string; model: string; limit: number | null; remaining: number | null;
  observedAt: Date; blockedUntil: Date | null; fresh: boolean;
};

export const customerReserve = (limit: number) => Math.ceil(limit * CUSTOMER_RESERVE_SHARE);

export type AccountState = "ok" | "low" | "used_up";
export function accountState(row: AccountLimit | null): AccountState {
  if (!row) return "ok";
  if (row.blockedUntil) return "used_up";
  if (!row.fresh || row.limit === null || row.remaining === null) return "ok";
  return row.remaining === 0 ? "used_up" : row.remaining <= customerReserve(row.limit) ? "low" : "ok";
}

export type BusinessUse = { clientId: string; used: number };

/**
 * Whether a business must leave what remains to the others. Each live business
 * is guaranteed an equal part of half the limit; the rest goes to whoever needs
 * it. Below its own guarantee, a business is never held back.
 */
export function overFairShare(row: Pick<AccountLimit, "limit" | "remaining" | "fresh">, live: BusinessUse[], clientId: string): boolean {
  if (!row.fresh || row.limit === null || row.remaining === null || !live.length) return false;
  const guarantee = Math.floor(row.limit * GUARANTEED_SHARE / live.length);
  const own = live.find(business => business.clientId === clientId);
  if (own && own.used < guarantee) return false;
  const keptForOthers = live.reduce((sum, business) =>
    business.clientId === clientId ? sum : sum + Math.max(0, guarantee - business.used), 0);
  return keptForOthers > 0 && row.remaining <= keptForOthers;
}

/** Requests each business with replies on has made in the last 24 hours, the window Groq counts. */
export async function liveBusinessUse(provider: string, model: string): Promise<BusinessUse[]> {
  return withSystemContext(async () => (await query<BusinessUse>(
    `select s.client_id "clientId", (select count(*)::int from agent_usage_events u where u.client_id=s.client_id
        and u.provider=$1 and u.model=$2 and u.created_at>now()-interval '24 hours') used
       from private_pilot_settings s where not s.paused and exists (select 1 from channels c where c.client_id=s.client_id
        and c.kind='instagram' and c.status='active' and c.settings->>'privatePilot'='true')`, [provider, model])).rows);
}

export async function readAccountLimits(provider = "groq"): Promise<AccountLimit[]> {
  return (await query<AccountLimit>(
    `select provider,model,limit_requests "limit",remaining_requests remaining,observed_at "observedAt",
        case when blocked_until>now() then blocked_until end "blockedUntil",
        observed_at>now()-make_interval(mins => $2::int) fresh
       from provider_account_limits where provider=$1 order by model`, [provider, FRESH_MINUTES])).rows;
}

/** Refuses a call the account can't afford. Customer replies may use everything that is left. */
export async function assertAccountCapacity(provider: string, model: string, clientId?: string): Promise<void> {
  if (provider !== "groq") return;
  let row: AccountLimit | undefined;
  try { row = (await readAccountLimits(provider)).find(entry => entry.model === model); }
  catch (error) { logWarn("llm.account_limit_unread", { provider, error }); return; }
  if (!row) return;
  const customer = currentTurnPurpose() === "customer_reply";
  if (row.blockedUntil) {
    if (!customer) throw new ProviderAccountReserveError(row.blockedUntil);
    // Deferred like a cooldown, so waiting doesn't use up the message's attempts.
    throw new ProviderCooldownError(provider, Math.max(1, Math.ceil((row.blockedUntil.getTime() - Date.now()) / 1000)));
  }
  if (!customer && accountState(row) !== "ok") {
    logWarn("llm.account_reserved_for_customers", { provider, model, remaining: row.remaining, limit: row.limit });
    throw new ProviderAccountReserveError(new Date(row.observedAt.getTime() + FRESH_MINUTES * 60_000));
  }
  if (!customer || !clientId || !row.fresh || row.limit === null || row.remaining === null ||
      row.remaining > row.limit * GUARANTEED_SHARE) return;
  let live: BusinessUse[];
  try { live = await liveBusinessUse(provider, model); }
  catch (error) { logWarn("llm.business_share_unread", { provider, error }); return; }
  if (overFairShare(row, live, clientId)) {
    logWarn("llm.business_share_reached", { clientId, provider, model, remaining: row.remaining, limit: row.limit,
      used: live.find(business => business.clientId === clientId)?.used ?? null, liveBusinesses: live.length });
    throw new ProviderCooldownError(provider, SHARE_WAIT_SECONDS);
  }
}

const count = (value: string | null) => value !== null && /^\d{1,9}$/.test(value.trim()) ? Number(value) : null;

/** Saves what the provider reported on one response. */
export async function recordAccountLimit(provider: string, model: string, status: number, headers: Headers): Promise<void> {
  const limit = count(headers.get("x-ratelimit-limit-requests")) || null;
  const remaining = count(headers.get("x-ratelimit-remaining-requests"));
  const wait = status === 429 ? providerRetryAfter(headers.get("retry-after")) ?? 0 : 0;
  const blockedSeconds = wait > LONG_WAIT_SECONDS ? wait : null;
  if (remaining === null && blockedSeconds === null) return;
  try {
    await query(`insert into provider_account_limits(provider,model,limit_requests,remaining_requests,observed_at,blocked_until)
      values($1,$2,$3,$4,now(),now()+make_interval(secs => $5::int))
      on conflict(provider,model) do update set limit_requests=coalesce(excluded.limit_requests,provider_account_limits.limit_requests),
        remaining_requests=coalesce(excluded.remaining_requests,provider_account_limits.remaining_requests),
        observed_at=excluded.observed_at,blocked_until=excluded.blocked_until`,
      [provider, model, limit, remaining, blockedSeconds]);
  } catch (error) { logWarn("llm.account_limit_unsaved", { provider, model, error }); }
  if (blockedSeconds !== null || (limit !== null && remaining !== null && remaining <= customerReserve(limit)))
    logWarn("llm.account_low", { provider, model, remaining, limit, blockedSeconds });
}

/** fetch for a Groq client: records the account figure from every response, including errors. */
export const accountObservingFetch = (provider: string, model: string): typeof fetch => async (input, init) => {
  const response = await fetch(input, init);
  await recordAccountLimit(provider, model, response.status, response.headers);
  return response;
};
