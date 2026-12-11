import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  recordAuditLog: vi.fn(),
  check: vi.fn(),
  failure: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  login: mocks.login,
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: mocks.recordAuditLog,
}));

vi.mock("@/lib/login-throttle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/login-throttle")>()),
  checkLoginAttempt: mocks.check,
  recordLoginFailure: mocks.failure,
  recordLoginSuccess: mocks.success,
}));

import { POST } from "@/app/api/auth/login/route";

function request(extraHeaders: Record<string, string> = {}, next?: string) {
  const form = new FormData();
  form.set("email", "owner@example.com");
  form.set("password", "a-password");
  if (next) form.set("next", next);
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { host: "localhost", origin: "http://localhost", ...extraHeaders },
    body: form,
  });
}

describe("login route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.check.mockResolvedValue({ allowed: true, delayMs: 0 });
    mocks.failure.mockResolvedValue(undefined);
    mocks.success.mockResolvedValue(undefined);
  });

  it("keeps invalid credential responses generic and counts the failure against the client address", async () => {
    mocks.login.mockResolvedValueOnce({ status: "failed" });

    const response = await POST(request({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost/login?error=1");
    expect(mocks.login).toHaveBeenCalledWith("owner@example.com", "a-password");
    expect(mocks.check).toHaveBeenCalledWith({ email: "owner@example.com", ip: "203.0.113.9" });
    expect(mocks.failure).toHaveBeenCalledWith({ ip: "203.0.113.9" });
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("redirects successful logins to the role landing page", async () => {
    mocks.login.mockResolvedValueOnce({
      status: "signed_in",
      user: { userId: "user-1", email: "owner@example.com", name: "Owner", role: "client", clientId: "client-1" },
    });

    const response = await POST(request());

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost/client");
    expect(mocks.success).toHaveBeenCalledWith({ email: "owner@example.com" });
  });

  it("sends enrolled operators to the code step and unenrolled operators to enrolment only", async () => {
    mocks.login.mockResolvedValueOnce({ status: "mfa_required" });
    let response = await POST(request({}, "/admin"));
    expect(response.headers.get("location")).toBe("http://localhost/login/mfa?next=%2Fadmin");
    mocks.login.mockResolvedValueOnce({ status: "mfa_enrolment_required", user: { role: "operator" } });
    response = await POST(request());
    expect(response.headers.get("location")).toBe("http://localhost/account/mfa");
  });

  it("returns a delay with Retry-After instead of checking the password while throttled", async () => {
    mocks.check.mockResolvedValueOnce({ allowed: false, bucket: "account", retryAfterSeconds: 32 });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("32");
    expect((await response.json()).error).toContain("32 seconds");
    expect(mocks.login).not.toHaveBeenCalled();
  });
});
