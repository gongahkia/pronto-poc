import { vi } from "vitest";

/**
 * Shared setup for the live Groq checks: the synthetic demo business (the only
 * one the free-tier guard lets call Groq locally), with every database query
 * faked. Nothing connects to a database.
 */
export const LIVE_CLIENT_ID = "00000000-0000-4000-8000-00000000a101";
const FAKE_LOCAL_TEST_DB = "postgres://live-check:unused@127.0.0.1:1/pronto_test";
export const hasGroqKey = Boolean(process.env.GROQ_API_KEY);

export function enableLiveGroq() {
  for (const name of ["PRONTO_DEMO_REAL_AI_APPROVED", "PRONTO_GROQ_FREE_TIER_CONFIRMED", "PRONTO_CUSTOMER_DEMO_ENABLED"]) vi.stubEnv(name, "1");
  vi.stubEnv("PRONTO_USE_MOCK_AI", "0");
  // The demo boundary insists on a local test database; queries are faked, so this URL is never dialled.
  vi.stubEnv("DATABASE_URL", FAKE_LOCAL_TEST_DB);
  vi.stubEnv("PRONTO_TEST_DATABASE_URL", FAKE_LOCAL_TEST_DB);
}

/** Groq's free tier limits tokens per minute: wait between live calls. */
export const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Answers the harness's model lookup; other queries go to `route`, else return no rows. */
export function fakeDatabase(route: (sql: string, params: unknown[]) => unknown[] | undefined = () => undefined) {
  const writes: string[] = [];
  const impl = async (sql: string, params: unknown[] = []) => {
    // Business data writes only; the harness's own usage metering is expected.
    if (/^\s*(insert|update|delete)\b/i.test(sql) && !/agent_usage_events|usage_events|provider_cooldowns/i.test(sql))
      writes.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
    if (/shobj_description/i.test(sql)) return { rows: [{ safe: true }] };
    if (/from agent_configs/i.test(sql)) return { rows: [{ response_provider: "groq", response_model: "openai/gpt-oss-20b" }] };
    return { rows: route(sql, params) ?? [] };
  };
  return { impl, writes };
}
