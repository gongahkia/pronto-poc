import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { query } from "@/lib/db";
import { assertPrivatePilotEnvironment, assertPrivatePilotStagingSetup } from "@/lib/private-pilot-health";
vi.mock("@/lib/db", () => ({ query: vi.fn() }));
beforeEach(() => {
  for (const [key, value] of Object.entries({ PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_DEPLOYMENT_PROFILE: "standard", PRONTO_SELF_SERVE_ENABLED: "1",
    PRONTO_CUSTOMER_DEMO_ENABLED: "0", PRONTO_CUSTOMER_SIMULATOR_ENABLED: "0", PRONTO_DEMO_ONLY_DELIVERY: "0", PRONTO_HOSTED_INSTAGRAM: "0",
    PRONTO_DEMO_INSTAGRAM_ENABLED: "0", PRONTO_USE_MOCK_AI: "0", PRONTO_PILOT_INFERENCE_APPROVED: "1", PRONTO_DISABLE_TENANT_SQL_GATE: "0",
    GROQ_API_KEY: "fixture-only", PRONTO_PILOT_META_ENABLED: "1", META_APP_ID: "1234", META_APP_SECRET: "fixture-app-secret-never-live",
    META_INSTAGRAM_CONFIG_ID: "5678", META_WEBHOOK_VERIFY_TOKEN: "fixture-webhook-token-over-32-characters", APP_BASE_URL: "https://pilot.fixture.invalid",
    DATABASE_URL: "postgres://runtime@db.fixture.invalid/pilot?sslmode=verify-full", PRONTO_ENVIRONMENT: "staging",
    PRONTO_PILOT_DATABASE_MARKER: "pronto:private-pilot:staging:7a2ba701-d8f9-48b4-8d24-3c1a54e7f4f9",
    AUTH_SECRET: "fixture-authentication-secret-0123456789abcdef", PRONTO_SECRETS_KEY: "fixture-encryption-secret-0123456789abcdef" })) vi.stubEnv(key, value);
  vi.mocked(query).mockResolvedValue({ rows: [{ matches: true, privileged: false }], rowCount: 1, command: "SELECT", oid: 0, fields: [] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

function configureStagingSetup() {
  vi.stubEnv("PRONTO_PILOT_STAGING_SETUP", "1");
  vi.stubEnv("PRONTO_PILOT_META_ENABLED", "0");
  vi.stubEnv("PRONTO_PILOT_INFERENCE_APPROVED", "0");
  vi.stubEnv("GROQ_API_KEY", undefined);
  vi.stubEnv("META_APP_SECRET", undefined);
}

it("allows the staging setup without provider credentials and rejects live readiness", async () => {
  configureStagingSetup();
  await expect(assertPrivatePilotStagingSetup()).resolves.toBeUndefined();
  await expect(assertPrivatePilotEnvironment()).rejects.toThrow("live processing");
});

it.each([
  ["PRONTO_ENVIRONMENT", "production"],
  ["PRONTO_PILOT_META_ENABLED", "1"],
  ["PRONTO_PILOT_INFERENCE_APPROVED", "1"],
  ["PRONTO_CUSTOMER_DEMO_ENABLED", "1"],
])("rejects staging setup with unsafe %s", async (key, value) => {
  configureStagingSetup();
  vi.stubEnv(key, value);
  await expect(assertPrivatePilotStagingSetup()).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
});

it("requires a private identity, least-privilege role and complete production configuration", async () => {
  await expect(assertPrivatePilotEnvironment()).resolves.toBeUndefined();
  vi.mocked(query).mockResolvedValue({ rows: [{ matches: false, privileged: false }], rowCount: 1, command: "SELECT", oid: 0, fields: [] });
  await expect(assertPrivatePilotEnvironment()).rejects.toThrow("identity");
  vi.mocked(query).mockResolvedValue({ rows: [{ matches: true, privileged: true }], rowCount: 1, command: "SELECT", oid: 0, fields: [] });
  await expect(assertPrivatePilotEnvironment()).rejects.toThrow("role");
});

it("names missing or malformed live settings without including their values", async () => {
  vi.stubEnv("GROQ_API_KEY", undefined);
  vi.stubEnv("META_APP_SECRET", "private-value");
  vi.stubEnv("META_INSTAGRAM_CONFIG_ID", "copied-label");
  const failure = await assertPrivatePilotEnvironment().catch((error: Error) => error.message);
  expect(failure).toBe("Private pilot live processing configuration is incomplete. Check META_APP_SECRET, META_INSTAGRAM_CONFIG_ID, GROQ_API_KEY.");
  expect(query).not.toHaveBeenCalled();
});

it("reports an unavailable database without including the connection error", async () => {
  vi.mocked(query).mockRejectedValue(new Error("raw connection detail"));
  const failure = await assertPrivatePilotEnvironment().catch((error: Error) => error.message);
  expect(failure).toBe("Database identity check could not connect or run. Check the private DATABASE_URL and runtime role.");
});

it.each([
  ["PRONTO_CUSTOMER_DEMO_ENABLED", "1"], ["PRONTO_CUSTOMER_SIMULATOR_ENABLED", "1"], ["PRONTO_USE_MOCK_AI", "1"],
  ["PRONTO_PILOT_INFERENCE_APPROVED", "0"], ["AUTH_SECRET", "weak"], ["DATABASE_URL", "postgres://runtime@db.fixture.invalid/pilot?sslmode=disable"],
  ["APP_BASE_URL", "http://pilot.fixture.invalid"], ["PRONTO_ENVIRONMENT", "production"],
])("fails closed for unsafe %s", async (key, value) => {
  vi.stubEnv(key, value); await expect(assertPrivatePilotEnvironment()).rejects.toThrow();
});
