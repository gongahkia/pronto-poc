// @vitest-environment node
import { describe, expect, it } from "vitest";
import { disconnectedSenderAllowed, receivesWhileDisconnected } from "@/lib/channels/inbound-disconnected";
import type { Channel } from "@/lib/types";

describe("disconnected pilot channel storage", () => {
  it("stores DMs only for pilot channels that can no longer reply", () => {
    const channel = (status: string, settings: Record<string, unknown>) => ({ status, settings: { privatePilot: true, ...settings } }) as unknown as Channel;
    expect(receivesWhileDisconnected(channel("disabled", { connectionState: "expired" }))).toBe(true);
    expect(receivesWhileDisconnected(channel("disabled", { connectionState: "connected" }))).toBe(true);
    expect(receivesWhileDisconnected(channel("draft", { connectionState: "revoked" }))).toBe(true);
    expect(receivesWhileDisconnected(channel("draft", { connectionState: "connected" }))).toBe(false);
    expect(receivesWhileDisconnected(channel("active", { connectionState: "expired" }))).toBe(false);
    expect(receivesWhileDisconnected({ status: "disabled", settings: {} } as unknown as Channel)).toBe(false);
    expect(disconnectedSenderAllowed(channel("disabled", {}), "any")).toBe(true);
    expect(disconnectedSenderAllowed(channel("disabled", { stagingTest: { username: "tester", senderId: "222" } }), "222")).toBe(true);
    expect(disconnectedSenderAllowed(channel("disabled", { stagingTest: { username: "tester" } }), "222")).toBe(false);
  });
});
