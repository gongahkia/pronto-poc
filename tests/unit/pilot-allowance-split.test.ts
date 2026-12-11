// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { PilotModelAllowanceError, pilotAllowanceLimits, pilotOwnerWorkShare } from "@/lib/private-pilot";

describe("private pilot allowance split", () => {
  afterEach(() => vi.unstubAllEnvs());
  const settings = { daily_call_limit: 200, daily_token_limit: "400000" };

  it("lets customer replies use the full allowance and owner work 40% by default", () => {
    expect(pilotOwnerWorkShare()).toBe(0.4);
    expect(pilotAllowanceLimits(settings, "customer_reply")).toEqual({ calls: 200, tokens: 400000 });
    expect(pilotAllowanceLimits(settings, "owner_work")).toEqual({ calls: 80, tokens: 160000 });
  });

  it("reads a valid share from the environment and ignores invalid values", () => {
    vi.stubEnv("PRONTO_PILOT_OWNER_WORK_SHARE", "0.25");
    expect(pilotAllowanceLimits(settings, "owner_work")).toEqual({ calls: 50, tokens: 100000 });
    for (const value of ["0", "-1", "1.5", "half"]) {
      vi.stubEnv("PRONTO_PILOT_OWNER_WORK_SHARE", value);
      expect(pilotOwnerWorkShare()).toBe(0.4);
    }
  });

  it("keeps at least one owner call on tiny limits", () => {
    expect(pilotAllowanceLimits({ daily_call_limit: 1, daily_token_limit: "1000" }, "owner_work")).toEqual({ calls: 1, tokens: 400 });
  });

  it("keeps reset semantics and records which share was exhausted", () => {
    const resetAt = new Date("2026-12-11T00:00:00Z");
    expect(new PilotModelAllowanceError(resetAt, "owner_work")).toMatchObject({ resetAt, purpose: "owner_work", name: "PilotModelAllowanceError" });
    expect(new PilotModelAllowanceError(null)).toMatchObject({ resetAt: null, purpose: "customer_reply" });
  });
});
