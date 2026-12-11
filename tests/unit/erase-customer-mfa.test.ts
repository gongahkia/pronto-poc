// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mfa: vi.fn(), erase: vi.fn() }));
vi.mock("@/lib/mfa", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mfa")>()),
  requireRecentOperatorMfa: mocks.mfa,
}));
vi.mock("@/lib/privacy-erase", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/privacy-erase")>()),
  eraseCustomer: mocks.erase,
}));

import { consoleEraseCustomer } from "@/lib/operator-console";
import { MfaError } from "@/lib/mfa";

const operator = { role: "operator", userId: "operator-1", clientId: null, email: "op@fixture.invalid", name: "Op" } as const;
const base = { action: "erase_customer", clientId: "client", channelKind: "instagram", customerHandle: "@diner" };

beforeEach(() => {
  vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
  vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe("customer erase step-up", () => {
  it("previews without an authenticator code", async () => {
    mocks.erase.mockResolvedValue({ dryRun: true, counts: {} });
    await consoleEraseCustomer(operator as never, { ...base, dryRun: true });
    expect(mocks.mfa).not.toHaveBeenCalled();
    expect(mocks.erase).toHaveBeenCalledOnce();
  });

  it("checks the authenticator code before a real erase and stops when it fails", async () => {
    const input = { ...base, confirm: "ERASE @diner", mfaCode: "123456" };
    mocks.mfa.mockRejectedValueOnce(new MfaError("Enter the current 6-digit authenticator code to confirm this action.", "required"));
    await expect(consoleEraseCustomer(operator as never, input)).rejects.toBeInstanceOf(MfaError);
    expect(mocks.erase).not.toHaveBeenCalled();
    mocks.mfa.mockResolvedValueOnce(undefined);
    mocks.erase.mockResolvedValue({ dryRun: false, counts: {} });
    await consoleEraseCustomer(operator as never, input);
    expect(mocks.mfa).toHaveBeenLastCalledWith(operator, "123456");
    expect(mocks.erase).toHaveBeenCalledOnce();
  });
});
