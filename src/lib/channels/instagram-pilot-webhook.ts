import { query } from "@/lib/db";
import { pilotMetaConfig } from "./instagram-unified";
import { instagramPayloadMatchesChannel, normalizeInstagramPayload } from "./instagram";
import { processInboundMessages } from "./process";
import { instagramOwnerEchoes, recordNativeOwnerReply } from "@/lib/self-serve/owner-replies";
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
    if (channel.status !== "active" || channel.settings.connectionState !== "connected") continue;
    const part = { object: "instagram", entry: [entry] };
    if (!instagramPayloadMatchesChannel(part, entry.id)) throw new Error("Instagram receiving account mismatch.");
    for (const echo of instagramOwnerEchoes(part, entry.id, config.appId)) await recordNativeOwnerReply(channel, echo);
    const result = await processInboundMessages(normalizeInstagramPayload(channel.id, part));
    accepted += result.accepted; duplicates += result.duplicates;
  }
  return { ok: true, accepted, duplicates };
}
