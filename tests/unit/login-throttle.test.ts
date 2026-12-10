import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));

import {
  ACCOUNT_MAX_DELAY_SECONDS, GLOBAL_DELAY_MS, GLOBAL_SLOW_THRESHOLD, IP_FAILURE_LIMIT,
  accountDelaySeconds, checkLoginAttempt, globalDelayMs, recordLoginFailure, recordLoginSuccess,
} from "@/lib/login-throttle";
import { clientIpFromHeaders } from "@/lib/http/client-ip";

const NOW = new Date("2026-12-10T03:04:05Z");

// Routes each SQL statement to a programmable bucket state.
function database(state: { global?: number; ipFailures?: number; accountWaitingUntil?: Date | null }) {
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith("delete")) return { rows: [], rowCount: 0 };
    if (sql.includes("insert into auth_login_attempts")) return { rows: [{ attempts: state.global ?? 1 }] };
    if (sql.includes("select attempts from auth_login_attempts")) return { rows: state.ipFailures === undefined ? [] : [{ attempts: state.ipFailures }] };
    if (sql.includes("insert into auth_login_delays")) return { rows: state.accountWaitingUntil ? [] : [{ attempts: 1 }] };
    if (sql.includes("select next_allowed_at")) return { rows: [{ next_allowed_at: state.accountWaitingUntil }] };
    throw new Error(`unexpected SQL: ${sql}`);
  });
}

describe("login throttle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PRONTO_LOGIN_THROTTLE", "1");
    vi.stubEnv("AUTH_SECRET", "unit-test-auth-secret-with-more-than-32-chars");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("delays an account exponentially after five attempts, capped at five minutes, never locking it", () => {
    expect([1, 2, 3, 4, 5].map(accountDelaySeconds)).toEqual([0, 0, 0, 0, 0]);
    expect([6, 7, 8, 9, 10].map(accountDelaySeconds)).toEqual([2, 4, 8, 16, 32]);
    expect(accountDelaySeconds(13)).toBe(256);
    expect(accountDelaySeconds(14)).toBe(ACCOUNT_MAX_DELAY_SECONDS);
    expect(accountDelaySeconds(10_000)).toBe(ACCOUNT_MAX_DELAY_SECONDS);
  });

  it("only slows everyone under extreme global volume and never blocks", async () => {
    expect(globalDelayMs(GLOBAL_SLOW_THRESHOLD)).toBe(0);
    expect(globalDelayMs(GLOBAL_SLOW_THRESHOLD + 1)).toBe(GLOBAL_DELAY_MS);
    database({ global: 1_000_000 });
    expect(await checkLoginAttempt({ email: "a@example.test", ip: null, now: NOW })).toEqual({ allowed: true, delayMs: GLOBAL_DELAY_MS });
  });

  it("returns the remaining account delay as Retry-After without counting the attempt", async () => {
    database({ accountWaitingUntil: new Date(NOW.getTime() + 31_500) });
    expect(await checkLoginAttempt({ email: "victim@example.test", ip: "198.51.100.7", now: NOW }))
      .toEqual({ allowed: false, bucket: "account", retryAfterSeconds: 32 });
  });

  it("blocks an address after repeated failures without consuming the account bucket", async () => {
    database({ ipFailures: IP_FAILURE_LIMIT });
    const decision = await checkLoginAttempt({ email: "victim@example.test", ip: "198.51.100.7", now: NOW });
    expect(decision).toMatchObject({ allowed: false, bucket: "ip" });
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("auth_login_delays as d"))).toBe(false);
    database({ ipFailures: IP_FAILURE_LIMIT - 1 });
    expect(await checkLoginAttempt({ email: "victim@example.test", ip: "198.51.100.7", now: NOW })).toEqual({ allowed: true, delayMs: 0 });
  });

  it("keys buckets by keyed hashes, never by raw email or address", async () => {
    database({});
    await checkLoginAttempt({ email: "Person@Example.test ", ip: "198.51.100.7", now: NOW });
    await recordLoginFailure({ ip: "198.51.100.7", now: NOW });
    await recordLoginSuccess({ email: "person@example.test" });
    const serialized = JSON.stringify(mocks.query.mock.calls);
    expect(serialized).not.toMatch(/person@example\.test/i);
    expect(serialized).not.toContain("198.51.100.7");
    const keys = mocks.query.mock.calls.map(([, values]) => (values as unknown[] | undefined)?.[0]).filter((key) => typeof key === "string") as string[];
    const account = keys.filter((key) => key.startsWith("login-account:"));
    expect(new Set(account).size).toBe(1); // normalised: the check and the success clear the same bucket
    expect(account[0]).toMatch(/^login-account:[0-9a-f]{64}$/);
    expect(keys.some((key) => /^login-ip:[0-9a-f]{64}$/.test(key))).toBe(true);
  });

  it("is a no-op outside production unless enabled, and fails closed without a strong secret", async () => {
    vi.stubEnv("PRONTO_LOGIN_THROTTLE", "0");
    expect(await checkLoginAttempt({ email: "a@example.test", ip: "198.51.100.7" })).toEqual({ allowed: true, delayMs: 0 });
    expect(mocks.query).not.toHaveBeenCalled();
    vi.stubEnv("PRONTO_LOGIN_THROTTLE", "1");
    vi.stubEnv("AUTH_SECRET", "short");
    await expect(checkLoginAttempt({ email: "a@example.test", ip: null })).rejects.toThrow(/authentication configuration/);
  });
});

describe("client address", () => {
  afterEach(() => vi.unstubAllEnvs());
  const headers = (value: string) => new Headers({ "x-forwarded-for": value });

  it("uses the first forwarded entry by default, as the existing guest throttle does", () => {
    expect(clientIpFromHeaders(headers("203.0.113.9, 10.0.0.1"))).toBe("203.0.113.9");
    expect(clientIpFromHeaders(headers("::ffff:203.0.113.9"))).toBe("203.0.113.9");
    expect(clientIpFromHeaders(headers("not-an-ip"))).toBeNull();
    expect(clientIpFromHeaders(new Headers())).toBeNull();
  });

  it("takes the address appended by trusted proxies when their count is configured", () => {
    vi.stubEnv("PRONTO_TRUSTED_PROXY_HOPS", "1");
    expect(clientIpFromHeaders(headers("6.6.6.6, 203.0.113.9"))).toBe("203.0.113.9");
    vi.stubEnv("PRONTO_TRUSTED_PROXY_HOPS", "2");
    expect(clientIpFromHeaders(headers("6.6.6.6, 203.0.113.9, 10.0.0.1"))).toBe("203.0.113.9");
    vi.stubEnv("PRONTO_TRUSTED_PROXY_HOPS", "0");
    expect(clientIpFromHeaders(headers("203.0.113.9"))).toBeNull();
  });
});
