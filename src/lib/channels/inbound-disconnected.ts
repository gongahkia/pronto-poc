import { transaction } from "@/lib/db";
import type { NormalizedInboundMessage } from "@/lib/channels/types";
import type { Channel } from "@/lib/types";

/** Connection states in which a private-pilot channel cannot reply. */
export const DISCONNECTED_CONNECTION_STATES = ["disconnected", "expired", "revoked"] as const;

/**
 * True for a private-pilot channel that can no longer reply: disabled (expired,
 * revoked, owner-disconnected or mid-reconnect) or in a disconnected state.
 * Connected drafts awaiting activation are excluded; their DMs are still dropped.
 */
export function receivesWhileDisconnected(channel: Channel): boolean {
  if (channel.settings.privatePilot !== true || channel.status === "active") return false;
  const state = String(channel.settings.connectionState ?? "");
  return channel.status === "disabled" || (DISCONNECTED_CONNECTION_STATES as readonly string[]).includes(state);
}

/** In staging, only the previously verified tester may be stored. */
export function disconnectedSenderAllowed(channel: Channel, senderId: string): boolean {
  if (!("stagingTest" in channel.settings)) return true;
  const test = channel.settings.stagingTest as { senderId?: unknown } | undefined;
  return typeof test?.senderId === "string" && test.senderId === senderId;
}

/**
 * Stores a customer DM that arrived while the channel was disconnected. The
 * message is visible to the owner and flags the conversation for review, but no
 * inbound job is created: there is no AI reply and nothing is ever sent from the
 * disconnected channel. Reconnecting does not replay these messages.
 */
export async function storeDisconnectedInboundMessage(inbound: NormalizedInboundMessage): Promise<{ duplicate: boolean; messageId: string | null }> {
  if (!inbound.externalMessageId || !inbound.externalThreadId) throw new Error("Inbound provider identity is missing.");
  return transaction(async (db) => {
    const channel = (await db.query<Channel>("select * from channels where id = $1 and kind = $2 for share",
      [inbound.channelId, inbound.channelKind])).rows[0];
    if (!channel || !receivesWhileDisconnected(channel) || !disconnectedSenderAllowed(channel, inbound.externalThreadId))
      return { duplicate: false, messageId: null };
    const conversation = await db.query<{ id: string }>(
      `insert into conversations (client_id, channel_id, external_thread_id, customer_name, customer_handle, owner_action_required)
       values ($1, $2, $3, $4, $5, true)
       on conflict (channel_id, external_thread_id) where deleted_at is null do update set
         customer_name = coalesce(excluded.customer_name, conversations.customer_name),
         customer_handle = excluded.customer_handle, last_message_at = now(), owner_action_required = true
       returning id`,
      [channel.client_id, channel.id, inbound.externalThreadId, inbound.customerName ?? null, inbound.customerHandle],
    );
    const inserted = await db.query<{ id: string }>(
      `insert into messages (conversation_id, client_id, channel_id, external_message_id, sender_role, body, metadata)
       values ($1, $2, $3, $4, 'customer', $5, $6)
       on conflict (channel_id, external_message_id) do nothing returning id`,
      [conversation.rows[0].id, channel.client_id, channel.id, inbound.externalMessageId, inbound.text,
        { raw: inbound.raw, channelKind: inbound.channelKind, aiPausedAtIngestion: true,
          receivedWhileDisconnected: true, connectionState: channel.settings.connectionState ?? null,
          providerOccurredAt: inbound.occurredAt ?? null, unsupportedMediaType: inbound.unsupportedMediaType ?? null }],
    );
    return { duplicate: !inserted.rows[0], messageId: inserted.rows[0]?.id ?? null };
  });
}
