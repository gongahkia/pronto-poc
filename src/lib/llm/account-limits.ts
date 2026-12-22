import { query } from "@/lib/db";
import { logWarn } from "@/lib/logger";
import { currentTurnPurpose } from "@/lib/agent/turn-budget";
import { ProviderCooldownError } from "@/lib/agent/processing-error";
import { ProviderAccountReserveError } from "@/lib/private-pilot";
import { providerRetryAfter } from "@/lib/llm/errors";

// Groq's daily request limit covers the whole account: every business, both
// workers and local live runs. Our own counters can't see all of that, so this
// keeps the figure Groq reports on each response and uses it to
// - stop calling once the account is used up, for every business at once, and
// - keep the last part of the day's requests for customer replies.
// Everything here is best-effort: if the figure can't be read or saved, the
// call goes ahead and Groq has the final say.

/** Share of the account's daily requests that owner work must leave for customers. */
export const CUSTOMER_RESERVE_SHARE = 0.3;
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

export async function readAccountLimits(provider = "groq"): Promise<AccountLimit[]> {
  return (await query<AccountLimit>(
    `select provider,model,limit_requests "limit",remaining_requests remaining,observed_at "observedAt",
        case when blocked_until>now() then blocked_until end "blockedUntil",
        observed_at>now()-make_interval(mins => $2::int) fresh
       from provider_account_limits where provider=$1 order by model`, [provider, FRESH_MINUTES])).rows;
}

/** Refuses a call the account can't afford. Customer replies may use everything that is left. */
export async function assertAccountCapacity(provider: string, model: string): Promise<void> {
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
