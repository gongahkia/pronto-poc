import { describe, expect, it } from "vitest";
import { instagramEdits } from "@/lib/channels/inbound-edit";
import { outageResumeMinutes } from "@/lib/channels/outage-recovery";
import { ensureUnifiedSubscription } from "@/lib/channels/instagram-unified";

const edits = (message_edit: unknown, sender = "customer") => instagramEdits({ entry: [{ messaging: [{ sender: { id: sender }, message_edit }] }] }, "business");

describe("edited Instagram messages", () => {
  it("reads Meta's edit event and ignores anything incomplete", () => {
    const edit = { threadId: "customer", externalMessageId: "m1", text: "Table for 6", edit: 2 };
    expect(edits({ mid: "m1", text: "Table for 6", num_edit: 2 })).toEqual([edit]);
    expect(edits({ mid: "m1", text: "Table for 6", num_edit: "2" })).toEqual([edit]);
    expect(edits({ mid: "m1", text: "Table for 6", num_edit: 2 }, "business")).toEqual([]);
    for (const bad of [{ mid: "m1", text: " ", num_edit: 1 }, { mid: "m1", num_edit: 1 }, { text: "x", num_edit: 1 }, { mid: "m1", text: "x" }, null])
      expect(edits(bad)).toEqual([]);
  });

  it("asks for edits too, but connects without them", async () => {
    for (const allowed of [true, false]) {
      let fields = ["comments"];
      const posts: string[] = [];
      const fetchFn = (async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "POST") {
          const asked = new URLSearchParams(String(init.body)).get("subscribed_fields")!;
          posts.push(asked);
          if (asked.includes("message_edit") && !allowed) return Response.json({ error: { code: 100 } }, { status: 400 });
          fields = asked.split(",");
          return Response.json({ success: true });
        }
        return Response.json({ data: [{ id: "1234", subscribed_fields: fields }] });
      }) as typeof fetch;
      await ensureUnifiedSubscription("5678", "fixture-only", "1234", fetchFn);
      expect(posts).toEqual(["comments,messages", "comments,messages,message_edit"]);
      expect(fields.includes("message_edit")).toBe(allowed);
    }
  });
});

it("bounds how late a message may be answered after an outage", () => {
  const minutes = (value?: string) => outageResumeMinutes({ PRONTO_OUTAGE_RESUME_MINUTES: value });
  expect([minutes(), minutes("45"), minutes("0"), minutes("9999"), minutes("soon")]).toEqual([120, 45, 0, 720, 0]);
});
