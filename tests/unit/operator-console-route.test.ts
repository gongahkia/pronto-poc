import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  support: vi.fn(),
  serviceLog: vi.fn(),
  environments: vi.fn(),
  action: vi.fn(),
  create: vi.fn(),
  erase: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getSessionUser: mocks.actor }));
vi.mock("@/lib/operator-environments", () => ({ getEnvironmentStatus: mocks.environments }));
vi.mock("@/lib/operator-console", () => ({
  readSupportTranscript: mocks.support,
  consoleServiceLog: mocks.serviceLog,
  consoleAction: mocks.action,
  createConsoleOperator: mocks.create,
  consoleEraseCustomer: mocks.erase,
}));
import { CustomerEraseError } from "@/lib/privacy-erase";
import { POST } from "@/app/api/operator/console/route";
const request = (body: unknown, origin = "http://localhost:3000") =>
  new Request("http://localhost:3000/api/operator/console", {
    method: "POST",
    headers: {
      origin,
      host: "localhost:3000",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
  vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
  vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
});
afterEach(() => vi.unstubAllEnvs());
describe("console mutation boundary", () => {
  it.each(["service_log", "environment_status"])("rejects cross-origin, anonymous and merchant requests for %s", async (name) => {
    const action = { action: name };
    expect((await POST(request(action, "https://evil.invalid"))).status).toBe(403);
    mocks.actor.mockResolvedValue(null);
    expect((await POST(request(action))).status).toBe(401);
    mocks.actor.mockResolvedValue({ role: "client", clientId: "merchant" });
    expect((await POST(request(action))).status).toBe(403);
    expect(mocks.action).not.toHaveBeenCalled();
    expect(mocks.support).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.serviceLog).not.toHaveBeenCalled();
    expect(mocks.environments).not.toHaveBeenCalled();
  });
  it("disables console actions on the shared public demo", async () => {
    mocks.actor.mockResolvedValue({ role: "operator" });
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "1");
    expect((await POST(request({ action: "service_log" }))).status).toBe(404);
    expect((await POST(request({ action: "environment_status" }))).status).toBe(404);
    expect(mocks.support).not.toHaveBeenCalled();
    expect(mocks.serviceLog).not.toHaveBeenCalled();
    expect(mocks.environments).not.toHaveBeenCalled();
  });
  it("serves environment status privately and takes no targets from the request", async () => {
    mocks.actor.mockResolvedValue({ role: "operator" });
    const report = { environments: [], checkedAt: "2026-12-05T00:00:00.000Z" };
    mocks.environments.mockResolvedValue(report);
    const response = await POST(request({ action: "environment_status", origin: "https://elsewhere.example.com" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(report);
    expect(mocks.environments).toHaveBeenCalledWith();
  });
  it("serves the log with the operator session and private caching", async () => {
    const actor = { role: "operator", userId: "real-actor", clientId: null };
    const entries = [{ id: "event", event: "outbound.sent" }];
    mocks.actor.mockResolvedValue(actor);
    mocks.serviceLog.mockResolvedValue(entries);
    const response = await POST(request({ action: "service_log" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ entries });
    expect(mocks.serviceLog).toHaveBeenCalledWith(actor);
  });
  it("uses the session identity, keeps support results private and sanitizes service errors", async () => {
    const actor = { role: "operator", userId: "real-actor", clientId: null };
    mocks.actor.mockResolvedValue(actor);
    mocks.support.mockResolvedValue({ messages: [], truncated: false });
    const response = await POST(
      request({ action: "support", actor: { userId: "spoofed" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.support.mock.calls[0][0]).toEqual(actor);
    mocks.action.mockRejectedValue(new Error("provider token SECRET"));
    const failure = await POST(request({ action: "pause" }));
    expect(failure.status).toBe(409);
    expect(await failure.text()).not.toContain("SECRET");
  });
  it("routes customer erasure with the session identity and returns safe validation errors", async () => {
    const actor = { role: "operator", userId: "real-actor", clientId: null };
    mocks.actor.mockResolvedValue(actor);
    mocks.erase.mockResolvedValue({ dryRun: false, identifierHash: "hash", channelIds: [], counts: { conversations: 1 } });
    const body = { action: "erase_customer", clientId: "client", channelKind: "instagram", customerHandle: "@diner", confirm: "ERASE @diner" };
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ ok: true, counts: { conversations: 1 } });
    expect(mocks.erase).toHaveBeenCalledWith(actor, body);
    expect(mocks.action).not.toHaveBeenCalled();
    mocks.erase.mockRejectedValue(new CustomerEraseError("Type confirm as ERASE."));
    const invalid = await POST(request(body));
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toEqual({ error: "Type confirm as ERASE." });
    mocks.erase.mockRejectedValue(new Error("database SECRET"));
    const failure = await POST(request(body));
    expect(failure.status).toBe(409);
    expect(await failure.text()).not.toContain("SECRET");
  });
  it("does not erase for merchant accounts", async () => {
    mocks.actor.mockResolvedValue({ role: "client", clientId: "merchant" });
    expect((await POST(request({ action: "erase_customer" }))).status).toBe(403);
    expect(mocks.erase).not.toHaveBeenCalled();
  });
});
