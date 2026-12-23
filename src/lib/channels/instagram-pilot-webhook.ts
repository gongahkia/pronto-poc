import { query } from "@/lib/db";
import { pilotMetaConfig } from "./instagram-unified";
import { instagramPayloadMatchesChannel, normalizeInstagramPayload } from "./instagram";
import { processInboundMessages } from "./process";
import { applyMessageEdit, instagramEdits } from "./inbound-edit";
import { instagramUnsends, removeUnsentMessage } from "./inbound-unsend";
import { inboundDebounceSeconds } from "./inbound-coalesce";
import { receivesWhileDisconnected, storeDisconnectedInboundMessage } from "./inbound-disconnected";
import { instagramOwnerEchoes, recordNativeOwnerReply } from "@/lib/self-serve/owner-replies";
import { stagingInstagramTesterAllows, verifyStagingInstagramTester } from "./instagram-staging-test";
import type { Channel } from "@/lib/types";

export async function ingestPilotInstagramPayload(payload: Record<string, unknown>) {
  const config = pilotMetaConfig();
  if (!config || payload.object !== "instagram" || !Array.isArray(payload.entry) || payload.entry.length > 100) throw new Error("Invalid Instagram batch.");
  let accepted = 0, duplicates = 0;
  for (const entry of payload.entry) {
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !/^\d+$/.test(entry.id)) throw new Error("Invalid Instagram account.");
    const channels = (await query<Channel>(`select * from channels where kind='instagram' and external_id=$1
      and settings->>'privatePilot'='true' and settings->>'metaAppId'=$2`, [entry.id, config.appId])).rows;
    if (!channels.length) continue;
    if (channels.length !== 1) throw new Error("Instagram account routing is ambiguous.");
    const channel = channels[0];
    const part = { object: "instagram", entry: [entry] };
    if (channel.status !== "active" || channel.settings.connectionState !== "connected") {
      // Keep customer text from a channel that can no longer reply; never answer it.
      if (!receivesWhileDisconnected(channel)) continue;
      if (!instagramPayloadMatchesChannel(part, entry.id)) throw new Error("Instagram receiving account mismatch.");
      for (const message of normalizeInstagramPayload(channel.id, part)) {
        const stored = await storeDisconnectedInboundMessage(message);
        if (stored.messageId) accepted += 1; else if (stored.duplicate) duplicates += 1;
      }
      await applyCustomerChanges(channel, part, entry.id);
      continue;
    }
    if (!instagramPayloadMatchesChannel(part, entry.id)) throw new Error("Instagram receiving account mismatch.");
    for (const echo of instagramOwnerEchoes(part, entry.id, config.appId)) {
      if (stagingInstagramTesterAllows(channel, echo.threadId)) await recordNativeOwnerReply(channel, echo);
    }
    const messages = normalizeInstagramPayload(channel.id, part);
    const authorized = [];
    const senders = new Map<string, boolean>();
    for (const message of messages) {
      const sender = message.externalThreadId;
      if (!senders.has(sender)) senders.set(sender, await verifyStagingInstagramTester(channel, sender));
      if (senders.get(sender)) authorized.push(message);
    }
    const result = await processInboundMessages(authorized, { debounceSeconds: inboundDebounceSeconds() });
    accepted += result.accepted; duplicates += result.duplicates;
    await applyCustomerChanges(channel, part, entry.id);
  }
  return { ok: true, accepted, duplicates };
}

/** Edits and unsends, after storing, so a message sent and changed in one batch is handled too. */
async function applyCustomerChanges(channel: Channel, part: Record<string, unknown>, accountId: string) {
  for (const edit of instagramEdits(part, accountId)) await applyMessageEdit(channel, edit);
  for (const unsend of instagramUnsends(part, accountId)) await removeUnsentMessage(channel, unsend);
}
