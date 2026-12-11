// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionExpiryWarningDays, pilotConnectionWarning } from "@/lib/channels/instagram-pilot";
import type { Channel } from "@/lib/types";

const now = Date.parse("2026-12-10T00:00:00Z"), day = 86_400_000;
const channel = (credentials: Record<string, unknown>, settings: Record<string, unknown> = {}) =>
  ({ settings: { privatePilot: true, authMode: "unified_login", ...settings }, credentials }) as unknown as Channel;
const at = (days: number) => new Date(now + days * day).toISOString();

describe("pilot connection expiry warning", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("warns about the soonest token or data-access expiry inside the window", () => {
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(30), dataAccessExpiresAt: at(3) }), now))
      .toEqual({ kind: "data_access", expiresAt: at(3) });
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(2), dataAccessExpiresAt: at(5) }), now))
      .toEqual({ kind: "token", expiresAt: at(2) });
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(7) }), now)).toMatchObject({ kind: "token" });
  });

  it("ignores far, already expired, missing or non-pilot expiries", () => {
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(8), dataAccessExpiresAt: null }), now)).toBeNull();
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(-1) }), now)).toBeNull();
    expect(pilotConnectionWarning(channel({}), now)).toBeNull();
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(1) }, { authMode: "instagram_login" }), now)).toBeNull();
  });

  it("reads the warning window from the environment", () => {
    expect(connectionExpiryWarningDays()).toBe(7);
    vi.stubEnv("PRONTO_CONNECTION_EXPIRY_WARNING_DAYS", "14");
    expect(pilotConnectionWarning(channel({ tokenExpiresAt: at(10) }), now)).toMatchObject({ kind: "token" });
    vi.stubEnv("PRONTO_CONNECTION_EXPIRY_WARNING_DAYS", "-2");
    expect(connectionExpiryWarningDays()).toBe(7);
  });
});
