import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), complete: vi.fn(), check: vi.fn(), failure: vi.fn(), success: vi.fn() }));
vi.mock("@/lib/auth", () => ({ readMfaChallenge: mocks.read, completeMfaChallenge: mocks.complete }));
vi.mock("@/lib/login-throttle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/login-throttle")>()),
  checkMfaAttempt: mocks.check, recordLoginFailure: mocks.failure, recordMfaSuccess: mocks.success,
}));
import { POST } from "@/app/api/auth/mfa/verify/route";

const request = (code: string, next?: string) => {
  const form = new FormData();
  form.set("code", code);
  if (next) form.set("next", next);
  return new Request("http://localhost/api/auth/mfa/verify", {
    method: "POST", headers: { host: "localhost", origin: "http://localhost" }, body: form,
  });
};
const operator = { userId: "op-1", email: "op@example.test", name: "Op", role: "operator", clientId: null };

describe("MFA verification route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    mocks.read.mockResolvedValue({ userId: "op-1", sv: 1, exp: Date.now() / 1000 + 60 });
    mocks.check.mockResolvedValue({ allowed: true, delayMs: 0 });
    mocks.failure.mockResolvedValue(undefined);
    mocks.success.mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sends an expired challenge back to the password step without checking a code", async () => {
    mocks.read.mockResolvedValue(null);
    const response = await POST(request("123456"));
    expect(response.headers.get("location")).toBe("http://localhost/login?error=expired");
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("throttles per user before verifying", async () => {
    mocks.check.mockResolvedValue({ allowed: false, bucket: "account", retryAfterSeconds: 8 });
    const response = await POST(request("123456"));
    expect(response.status).toBe(429);
    expect(mocks.check).toHaveBeenCalledWith({ userId: "op-1", ip: null });
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("returns a wrong code to the code step and counts it", async () => {
    mocks.complete.mockResolvedValue({ status: "failed" });
    const response = await POST(request("000000", "/admin"));
    expect(response.headers.get("location")).toBe("http://localhost/login/mfa?error=1&next=%2Fadmin");
    expect(mocks.failure).toHaveBeenCalled();
  });

  it("signs in with a code and routes recovery-code sign-ins to authenticator replacement", async () => {
    mocks.complete.mockResolvedValueOnce({ status: "signed_in", user: operator, method: "totp" });
    expect((await POST(request("123456"))).headers.get("location")).toBe("http://localhost/admin");
    mocks.complete.mockResolvedValueOnce({ status: "signed_in", user: operator, method: "recovery_code", recoveryCodesRemaining: 9 });
    expect((await POST(request("abcde-fghij"))).headers.get("location")).toBe("http://localhost/admin/security?recovery=1");
    expect(mocks.success).toHaveBeenCalledWith({ userId: "op-1" });
  });
});
