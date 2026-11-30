import { beforeEach, afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  onboard: vi.fn(),
  businesses: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getSessionUser: mocks.actor }));
vi.mock("@/lib/operator-onboarding", () => ({
  onboardBusiness: mocks.onboard,
}));
vi.mock("@/lib/operator-console", () => ({
  consoleBusinesses: mocks.businesses,
}));
import { POST } from "@/app/api/operator/onboarding-business/route";
import { GET } from "@/app/api/operator/business-search/route";
const request = (origin = "http://localhost:3000") =>
  new Request("http://localhost:3000/api/operator/onboarding-business", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      requestId: "request",
      actor: { role: "operator", userId: "spoofed" },
    }),
  });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
  vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
  vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
});
afterEach(() => vi.unstubAllEnvs());
it("rejects cross-origin creation and unauthorized palette/onboarding access", async () => {
  expect((await POST(request("https://evil.invalid"))).status).toBe(403);
  mocks.actor.mockResolvedValue(null);
  expect((await POST(request())).status).toBe(401);
  expect(
    (
      await GET(
        new Request("http://localhost:3000/api/operator/business-search"),
      )
    ).status,
  ).toBe(401);
  mocks.actor.mockResolvedValue({ role: "client", clientId: "merchant" });
  expect((await POST(request())).status).toBe(403);
  expect(
    (
      await GET(
        new Request("http://localhost:3000/api/operator/business-search"),
      )
    ).status,
  ).toBe(403);
  mocks.actor.mockResolvedValue({ role: "operator" });
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "1");
  expect((await POST(request())).status).toBe(404);
  expect(
    (
      await GET(
        new Request("http://localhost:3000/api/operator/business-search"),
      )
    ).status,
  ).toBe(404);
  expect(mocks.onboard).not.toHaveBeenCalled();
  expect(mocks.businesses).not.toHaveBeenCalled();
});
it("returns only business navigation metadata and keeps invitations private", async () => {
  const actor = { role: "operator", userId: "real-founder", clientId: null };
  mocks.actor.mockResolvedValue(actor);
  mocks.businesses.mockResolvedValue([
    { id: "business", name: "Shop", credentials: "SECRET", email: "PRIVATE" },
  ]);
  const search = await GET(
    new Request("http://localhost:3000/api/operator/business-search?q=Shop"),
  );
  expect(await search.json()).toEqual({
    businesses: [{ id: "business", name: "Shop" }],
  });
  expect(search.headers.get("cache-control")).toBe("private, no-store");
  mocks.onboard.mockResolvedValue({
    clientId: "business",
    invitation: { token: "PRIVATE_INVITATION", expiresAt: "later" },
  });
  const created = await POST(request());
  expect(created.status).toBe(200);
  expect(created.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.onboard.mock.calls[0][0]).toEqual(actor);
  mocks.onboard.mockRejectedValue(Error("DATABASE PASSWORD SECRET"));
  const failed = await POST(request());
  expect(failed.status).toBe(409);
  expect(await failed.text()).not.toContain("SECRET");
});
