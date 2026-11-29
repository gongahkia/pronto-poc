import { beforeEach, afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ actor: vi.fn(), add: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSessionUser: mocks.actor }));
vi.mock("@/lib/business-support-notes", () => ({ addSupportNote: mocks.add }));
import { POST } from "@/app/api/client/conversations/[conversationId]/support-notes/route";
const request = (origin = "http://localhost:3000") =>
  new Request(
    "http://localhost:3000/api/client/conversations/id/support-notes",
    {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Owner feedback", clientId: "spoofed" }),
    },
  );
const params = { params: Promise.resolve({ conversationId: "conversation" }) };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
  vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
  vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
});
afterEach(() => vi.unstubAllEnvs());
it("rejects cross-origin, anonymous, operator and public-demo note creation", async () => {
  expect((await POST(request("https://evil.invalid"), params)).status).toBe(
    403,
  );
  mocks.actor.mockResolvedValue(null);
  expect((await POST(request(), params)).status).toBe(401);
  mocks.actor.mockResolvedValue({ role: "operator" });
  expect((await POST(request(), params)).status).toBe(403);
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "1");
  expect((await POST(request(), params)).status).toBe(404);
  expect(mocks.add).not.toHaveBeenCalled();
});
it("uses the signed-in business identity and sanitizes errors", async () => {
  const actor = { role: "client", clientId: "real-business", userId: "owner" };
  mocks.actor.mockResolvedValue(actor);
  mocks.add.mockResolvedValue({ id: "note" });
  const response = await POST(request(), params);
  expect(response.status).toBe(200);
  expect(mocks.add).toHaveBeenCalledWith(
    actor,
    "conversation",
    "Owner feedback",
  );
  mocks.add.mockRejectedValue(Error("SECRET"));
  const failure = await POST(request(), params);
  expect(failure.status).toBe(409);
  expect(await failure.text()).not.toContain("SECRET");
});
