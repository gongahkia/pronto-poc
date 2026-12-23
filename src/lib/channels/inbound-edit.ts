import { transaction } from "@/lib/db";
import { logInfo } from "@/lib/logger";
import type { Channel } from "@/lib/types";
import { isRecord, waitingRepliesFor, withdrawReply } from "./inbound-unsend";

/**
 * Customers can edit an Instagram message. Meta sends the new text in a
 * `message_edit` event (its own webhook field, next to `messages`).
 *
 * Pronto updates its copy and rewrites a reply that hasn't gone out. The new
 * text goes through triage like any message. A reply already sent stays, and so
 * does a handover. Meta doesn't say whether an edit always keeps the message's
 * ID, so an edit to an unknown message is logged and ignored, never answered.
 */
export type MessageEdit = { threadId: string; externalMessageId: string; text: string; edit: number };

export function instagramEdits(payload: Record<string, unknown>, igUserId: string): MessageEdit[] {
  const found: MessageEdit[] = [];
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    if (!isRecord(entry) || !Array.isArray(entry.messaging)) continue;
    for (const event of entry.messaging) {
      if (!isRecord(event) || !isRecord(event.message_edit) || !isRecord(event.sender)) continue;
      const { mid, text, num_edit } = event.message_edit;
      // Meta's sample shows num_edit in quotes, so accept a number or a string.
      const edit = typeof num_edit === "number" || typeof num_edit === "string" && /^\d{1,4}$/.test(num_edit) ? Number(num_edit) : NaN;
      if (typeof event.sender.id !== "string" || event.sender.id === igUserId) continue;
      if (typeof mid !== "string" || typeof text !== "string" || !text.trim() || !Number.isInteger(edit) || edit < 1) continue;
      found.push({ threadId: event.sender.id, externalMessageId: mid, text, edit });
    }
  }
  return found;
}

/** Applies an edit. False when the message is unknown or unsent, or a newer edit is already saved. */
export async function applyMessageEdit(channel: Pick<Channel, "id" | "client_id">, edit: MessageEdit): Promise<boolean> {
  return transaction(async (db) => {
    // Updated, not only locked, for the same reason as in removeUnsentMessage.
    const conversation = (await db.query<{ id: string }>(
      `update conversations c set external_thread_id = c.external_thread_id from messages m
       where m.client_id = $1 and m.channel_id = $2 and m.external_message_id = $3 and m.sender_role = 'customer'
         and c.id = m.conversation_id and c.client_id = m.client_id and c.external_thread_id = $4
       returning c.id`,
      [channel.client_id, channel.id, edit.externalMessageId, edit.threadId])).rows[0];
    if (!conversation) {
      logInfo("inbox.edit_unknown_message", { clientId: channel.client_id, channelId: channel.id });
      return false;
    }
    // Dropping imageReading makes an attached picture be read again with the new caption.
    // unsupportedMediaType stays: a payment screenshot must still reach a person.
    const message = (await db.query<{ id: string }>(
      `update messages set body = $4, metadata = (case when metadata #> '{raw,message,text}' is null then metadata
             else jsonb_set(metadata, '{raw,message,text}', to_jsonb($4::text)) end) - 'imageReading'
           || jsonb_build_object('editNumber', $5::int, 'edits', coalesce((metadata->>'edits')::int, 0) + 1, 'editedAt', now())
       where client_id = $1 and channel_id = $2 and external_message_id = $3 and not metadata ? 'unsentAt'
         and coalesce((metadata->>'editNumber')::int, 0) < $5::int
       returning id`,
      [channel.client_id, channel.id, edit.externalMessageId, edit.text, edit.edit])).rows[0];
    if (!message) return false;
    await db.query("update knowledge_review_items set question = $3, updated_at = now() where client_id = $1 and message_id = $2",
      [channel.client_id, message.id, edit.text.slice(0, 4000)]);
    const waiting = await waitingRepliesFor(db, channel.client_id, conversation.id, message.id);
    for (const reply of waiting) await withdrawReply(db, reply);
    logInfo("inbox.message_edited", { clientId: channel.client_id, conversationId: conversation.id,
      messageId: message.id, repliesCancelled: waiting.length });
    return true;
  });
}
