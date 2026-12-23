// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), create: vi.fn(), reset: vi.fn(), attempt: vi.fn(), failed: vi.fn(async () => {}), succeeded: vi.fn(async () => {}) }));
vi.mock("@/lib/auth", () => ({ requireUser: mocks.user }));
vi.mock("@/lib/pilot-policy", () => ({ privatePilotEnabled: () => true }));
vi.mock("@/lib/env", () => ({ appBaseUrl: () => "http://localhost:3000" }));
vi.mock("@/lib/http/csrf", () => ({ assertSameOrigin: () => null }));
vi.mock("@/lib/password-reset", () => ({ createPasswordResetLink: mocks.create, resetPasswordWithLink: mocks.reset }));
vi.mock("@/lib/login-throttle", () => ({ checkLoginAttempt: mocks.attempt, recordLoginFailure: mocks.failed, recordLoginSuccess: mocks.succeeded }));
import { POST as create } from "@/app/api/operator/password-resets/route";
import { POST as reset } from "@/app/api/auth/password-reset/route";

const send = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api", { method: "POST", body: JSON.stringify(body), headers });
beforeEach(() => { vi.clearAllMocks(); mocks.attempt.mockResolvedValue({ allowed: true }); mocks.user.mockResolvedValue({ role: "operator" }); });

it("gives a signed-in operator the link once, and never an agent key", async () => {
  mocks.create.mockResolvedValue({ id: "l1", expiresAt: "2026-12-24", token: "fixture-token" });
  const refused = await create(send({}, { authorization: "Bearer pbt_fixture", "x-pronto-agent-admin": "1" }));
  expect(refused.status).toBe(403); expect(mocks.create).not.toHaveBeenCalled();
  const response = await create(send({ clientId: "c1", email: "owner@fixture.invalid" }));
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ id: "l1", expiresAt: "2026-12-24", url: "http://localhost:3000/reset-password#token=fixture-token" });
});

it("resets without signing in, limits guesses and hides the cause of a failure", async () => {
  const body = { token: "t", email: "owner@fixture.invalid", password: "fixture-password" };
  expect(await (await reset(send(body))).json()).toEqual({ ok: true, next: "/login" });
  mocks.reset.mockRejectedValueOnce(new Error("private detail"));
  const failed = await reset(send(body));
  expect(failed.status).toBe(400); expect(await failed.text()).not.toContain("private detail"); expect(mocks.failed).toHaveBeenCalledTimes(1);
  mocks.attempt.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 60 }); mocks.reset.mockClear();
  expect((await reset(send(body))).status).toBe(429); expect(mocks.reset).not.toHaveBeenCalled();
});
