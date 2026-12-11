import { createHmac } from "node:crypto";
import { query } from "@/lib/db";

// Shared PostgreSQL buckets work across instances. Keys are HMACs; no raw email/IP storage.
//  - account (normalised email): exponential delay after a few attempts, never a permanent lockout;
//    a correct password clears it. Attempts are counted before the password check so parallel
//    guesses cannot bypass the delay.
//  - IP (when a usable address is known): failed attempts per 15-minute window, then 429 until the window ends.
//  - global: a safety valve that only adds a short delay under extreme volume; it never blocks.
export const ACCOUNT_FREE_ATTEMPTS = 5;
export const ACCOUNT_MAX_DELAY_SECONDS = 300;
export const ACCOUNT_IDLE_RESET_SECONDS = 60 * 60;
export const IP_FAILURE_LIMIT = 50;
export const IP_WINDOW_MS = 15 * 60 * 1000;
export const GLOBAL_WINDOW_MS = 60 * 1000;
export const GLOBAL_SLOW_THRESHOLD = 300;
export const GLOBAL_DELAY_MS = 1500;

export type ThrottleDecision =
  | { allowed: true; delayMs: number }
  | { allowed: false; retryAfterSeconds: number; bucket: "account" | "ip" };

export function loginThrottleEnabled(): boolean {
  return process.env.NODE_ENV === "production" || process.env.PRONTO_LOGIN_THROTTLE === "1";
}

function throttleSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("Login throttle requires server authentication configuration.");
  return secret;
}

export function throttleKey(kind: "account" | "ip" | "mfa", value: string): string {
  const normalized = kind === "account" ? value.trim().toLowerCase().slice(0, 320) : value.slice(0, 200);
  return `login-${kind}:${createHmac("sha256", throttleSecret()).update(`${kind}:${normalized}`).digest("hex")}`;
}

/** Seconds an account must wait after its Nth counted attempt: 0 for the first five, then 2, 4, 8 … capped at 5 minutes. */
export function accountDelaySeconds(attempts: number): number {
  if (attempts <= ACCOUNT_FREE_ATTEMPTS) return 0;
  return Math.min(2 ** (attempts - ACCOUNT_FREE_ATTEMPTS), ACCOUNT_MAX_DELAY_SECONDS);
}

export function globalDelayMs(attemptsThisMinute: number): number {
  return attemptsThisMinute > GLOBAL_SLOW_THRESHOLD ? GLOBAL_DELAY_MS : 0;
}

function windowStart(now: Date, size: number): Date {
  return new Date(Math.floor(now.getTime() / size) * size);
}

const nextAttempts = "case when d.updated_at < $2::timestamptz - make_interval(secs => $5) then 1 else d.attempts + 1 end";
const delayFor = (attempts: string) =>
  `least($4::float8, case when (${attempts}) <= $3 then 0 else power(2, (${attempts}) - $3) end)`;

/** Atomically counts an attempt against a delay bucket unless it is still waiting. */
async function consumeDelayBucket(key: string, now: Date): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  await query("delete from auth_login_delays where updated_at < $1", [new Date(now.getTime() - 86400000)]);
  const counted = await query<{ attempts: number }>(
    `insert into auth_login_delays as d (key, attempts, next_allowed_at, updated_at)
     values ($1, 1, $2::timestamptz + make_interval(secs => ${delayFor("1")}), $2)
     on conflict (key) do update set attempts = ${nextAttempts},
       next_allowed_at = $2::timestamptz + make_interval(secs => ${delayFor(nextAttempts)}), updated_at = $2
     where d.next_allowed_at <= $2
     returning attempts`,
    [key, now, ACCOUNT_FREE_ATTEMPTS, ACCOUNT_MAX_DELAY_SECONDS, ACCOUNT_IDLE_RESET_SECONDS],
  );
  if (counted.rows.length) return { allowed: true };
  const waiting = await query<{ next_allowed_at: Date }>("select next_allowed_at from auth_login_delays where key = $1", [key]);
  const until = waiting.rows[0]?.next_allowed_at ? new Date(waiting.rows[0].next_allowed_at).getTime() : now.getTime() + 1000;
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((until - now.getTime()) / 1000)) };
}

async function incrementWindow(key: string, start: Date): Promise<number> {
  const result = await query<{ attempts: number }>(
    `insert into auth_login_attempts(key,window_start,attempts) values($1,$2,1)
     on conflict(key,window_start) do update set attempts=auth_login_attempts.attempts+1 returning attempts`,
    [key, start],
  );
  return result.rows[0]?.attempts ?? 0;
}

async function checkSharedBuckets(ip: string | null, now: Date): Promise<ThrottleDecision> {
  await query("delete from auth_login_attempts where window_start<$1", [new Date(now.getTime() - 86400000)]);
  const delayMs = globalDelayMs(await incrementWindow("login-global", windowStart(now, GLOBAL_WINDOW_MS)));
  if (ip) {
    const start = windowStart(now, IP_WINDOW_MS);
    const failures = await query<{ attempts: number }>(
      "select attempts from auth_login_attempts where key=$1 and window_start=$2", [throttleKey("ip", ip), start]);
    if ((failures.rows[0]?.attempts ?? 0) >= IP_FAILURE_LIMIT) {
      return { allowed: false, bucket: "ip", retryAfterSeconds: Math.max(1, Math.ceil((start.getTime() + IP_WINDOW_MS - now.getTime()) / 1000)) };
    }
  }
  return { allowed: true, delayMs };
}

async function check(bucketKey: () => string, ip: string | null, now: Date): Promise<ThrottleDecision> {
  if (!loginThrottleEnabled()) return { allowed: true, delayMs: 0 };
  const key = bucketKey();
  const shared = await checkSharedBuckets(ip, now);
  if (!shared.allowed) return shared;
  const account = await consumeDelayBucket(key, now);
  if (!account.allowed) return { allowed: false, bucket: "account", retryAfterSeconds: account.retryAfterSeconds };
  return shared;
}

export async function checkLoginAttempt(input: { email: string; ip: string | null; now?: Date }): Promise<ThrottleDecision> {
  return check(() => throttleKey("account", input.email), input.ip, input.now ?? new Date());
}

export async function checkMfaAttempt(input: { userId: string; ip: string | null; now?: Date }): Promise<ThrottleDecision> {
  return check(() => throttleKey("mfa", input.userId), input.ip, input.now ?? new Date());
}

/** Counts a failed password/code against the IP bucket (the account bucket counted it already). */
export async function recordLoginFailure(input: { ip: string | null; now?: Date }): Promise<void> {
  if (!loginThrottleEnabled() || !input.ip) return;
  await incrementWindow(throttleKey("ip", input.ip), windowStart(input.now ?? new Date(), IP_WINDOW_MS));
}

export async function recordLoginSuccess(input: { email: string }): Promise<void> {
  if (!loginThrottleEnabled()) return;
  await query("delete from auth_login_delays where key = $1", [throttleKey("account", input.email)]);
}

export async function recordMfaSuccess(input: { userId: string }): Promise<void> {
  if (!loginThrottleEnabled()) return;
  await query("delete from auth_login_delays where key = $1", [throttleKey("mfa", input.userId)]);
}

export function throttledResponseBody(decision: Extract<ThrottleDecision, { allowed: false }>): { error: string } {
  const minutes = Math.ceil(decision.retryAfterSeconds / 60);
  return {
    error: decision.retryAfterSeconds < 60
      ? `Too many sign-in attempts. Please wait ${decision.retryAfterSeconds} seconds and try again.`
      : `Too many sign-in attempts. Please wait ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`,
  };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
