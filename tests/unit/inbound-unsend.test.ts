import { describe, expect, it } from "vitest";
import { instagramUnsends } from "@/lib/channels/inbound-unsend";
import { normalizeInstagramPayload } from "@/lib/channels/instagram";

const event = (sender: string, message: Record<string, unknown>) => ({ sender: { id: sender }, recipient: { id: "900" }, timestamp: 1, message });
const payload = (...messaging: unknown[]) => ({ object: "instagram", entry: [{ id: "900", messaging }] });

describe("unsent Instagram messages", () => {
  it("finds what customers unsent, and nothing else", () => {
    expect(instagramUnsends(payload(
      event("c1", { mid: "m1", is_deleted: true }),
      event("c1", { mid: "m2", text: "Open today?" }),
      event("c1", { mid: "m3", is_deleted: "true" }),
      event("900", { mid: "m4", is_deleted: true, is_echo: true }),
      event("900", { mid: "m5", is_deleted: true }),
      event("c1", { is_deleted: true }), null, { message: { is_deleted: true } },
    ), "900")).toEqual([{ threadId: "c1", externalMessageId: "m1" }]);
    expect(instagramUnsends({ entry: "x" }, "900")).toEqual([]);
  });

  it("never treats a deletion as a new message, even if it carries text", () => {
    expect(normalizeInstagramPayload("channel", payload(event("c1", { mid: "m1", text: "Old text", is_deleted: true })))).toEqual([]);
  });
});
