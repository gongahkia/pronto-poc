import { query, transaction, type Queryable } from "@/lib/db";
import { logInfo } from "@/lib/logger";
import type { Channel } from "@/lib/types";

/**
 * Customers can unsend an Instagram message, which removes it for both sides.
 * Meta then sends the message's ID again with `is_deleted: true`.
 *
 * Pronto deletes its copy of the content and cancels a reply that hasn't gone
 * out. The row stays as a placeholder: deleting it would also delete handovers
 * that point at it, and a repeated webhook could store the text again. A reply
 * already sent stays. If the reply also covered messages the customer kept,
 * those are answered again without the unsent one.
 */

export const UNSENT_BODY = "[Message unsent by the customer]";

export type Unsend = { threadId: string; externalMessageId: string };

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Messages customers unsent. The business's own unsent messages are ignored. */
export function instagramUnsends(payload: Record<string, unknown>, igUserId: string): Unsend[] {
  const found: Unsend[] = [];
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    if (!isRecord(entry) || !Array.isArray(entry.messaging)) continue;
    for (const event of entry.messaging) {
      if (!isRecord(event) || !isRecord(event.message) || !isRecord(event.sender)) continue;
      const { message, sender } = event;
      if (message.is_deleted !== true || message.is_echo === true || sender.id === igUserId) continue;
      if (typeof message.mid === "string" && typeof sender.id === "string")
        found.push({ threadId: sender.id, externalMessageId: message.mid });
    }
  }
  return found;
}

/** Deletes our copy of an unsent message. False when we never stored it or already did this. */
export async function removeUnsentMessage(channel: Pick<Channel, "id" | "client_id">, unsend: Unsend): Promise<boolean> {
  return transaction(async (db) => {
    // Updating the row, not only locking it, makes a reply being queued at the
    // same moment (serializable) retry and see that the message is gone.
    const conversation = (await db.query<{ id: string }>(
      `update conversations c set external_thread_id = c.external_thread_id from messages m
       where m.client_id = $1 and m.channel_id = $2 and m.external_message_id = $3 and m.sender_role = 'customer'
         and c.id = m.conversation_id and c.client_id = m.client_id and c.external_thread_id = $4
       returning c.id`,
      [channel.client_id, channel.id, unsend.externalMessageId, unsend.threadId])).rows[0];
    if (!conversation) return false;
    const message = (await db.query<{ id: string }>(
      `update messages set body = $4, metadata = jsonb_strip_nulls(jsonb_build_object(
           'channelKind', metadata->'channelKind', 'providerOccurredAt', metadata->'providerOccurredAt',
           'aiPausedAtIngestion', metadata->'aiPausedAtIngestion',
           'receivedWhileDisconnected', metadata->'receivedWhileDisconnected', 'unsentAt', clock_timestamp()))
       where client_id = $1 and channel_id = $2 and external_message_id = $3 and not metadata ? 'unsentAt'
       returning id`,
      [channel.client_id, channel.id, unsend.externalMessageId, UNSENT_BODY])).rows[0];
    if (!message) return false;
    await db.query("delete from knowledge_review_items where client_id = $1 and message_id = $2", [channel.client_id, message.id]);
    // A reply already being delivered ("sending") is checked again just before it is sent.
    const waiting = await waitingRepliesFor(db, channel.client_id, conversation.id, message.id);
    for (const reply of waiting) await withdrawReply(db, reply);
    logInfo("inbox.message_unsent", { clientId: channel.client_id, conversationId: conversation.id,
      messageId: message.id, repliesCancelled: waiting.length });
    return true;
  });
}

type WaitingReply = { id: string; client_id: string; metadata: Record<string, unknown> };

/** Replies to this message that are queued but not being sent yet. */
export async function waitingRepliesFor(db: Queryable, clientId: string, conversationId: string, messageId: string): Promise<WaitingReply[]> {
  return (await db.query<WaitingReply>(
    `select id, client_id, metadata from outbound_messages where client_id = $1 and conversation_id = $2
       and status in ('pending', 'failed') and metadata->>'purpose' = 'agent_answer'
       and (metadata->>'customerMessageId' = $3 or metadata->'turnMessageIds' ? $3) for update`,
    [clientId, conversationId, messageId])).rows;
}

/** The customer messages a queued reply answers. */
export function answeredMessageIds(metadata: Record<string, unknown>): string[] {
  const ids = Array.isArray(metadata.turnMessageIds) ? metadata.turnMessageIds : [metadata.customerMessageId];
  return ids.filter((id): id is string => typeof id === "string");
}

/** True when a message was unsent, or edited more often than when its answer was written (`edits`). */
export async function turnChanged(db: Queryable, clientId: string, messageIds: string[], edits: number): Promise<boolean> {
  const row = (await db.query<{ unsent: boolean; edits: number }>(
    `select coalesce(bool_or(metadata ? 'unsentAt'), false) unsent, coalesce(sum((metadata->>'edits')::int), 0)::int edits
     from messages where client_id = $1 and id::text = any($2::text[])`,
    [clientId, messageIds])).rows[0];
  return Boolean(row && (row.unsent || row.edits !== edits));
}

/** Deletes a reply that was never sent, and answers the messages the customer kept. */
export async function withdrawReply(db: Queryable, reply: WaitingReply): Promise<void> {
  await db.query("delete from outbound_messages where client_id = $1 and id = $2", [reply.client_id, reply.id]);
  await db.query("delete from messages where client_id = $1 and id::text = $2 and sender_role = 'agent'",
    [reply.client_id, String(reply.metadata.agentMessageId ?? "")]);
  const kept = await db.query("select 1 from messages where client_id = $1 and id::text = any($2::text[]) and not metadata ? 'unsentAt' limit 1",
    [reply.client_id, answeredMessageIds(reply.metadata)]);
  if (!kept.rowCount) return;
  await db.query(
    `update inbound_jobs set status = 'pending', attempt_count = 0, available_at = now(), lease_expires_at = null,
       completed_at = null, updated_at = now()
     where client_id = $1 and message_id::text = $2 and status in ('processing', 'completed')`,
    [reply.client_id, String(reply.metadata.customerMessageId ?? "")]);
}

/** True when an unsent message's turn still has messages to answer, because it had already absorbed later ones. */
export async function keptMessagesInTurn(job: { id: string; client_id: string }): Promise<boolean> {
  return Boolean((await query(
    `select 1 from inbound_jobs j join messages m on m.id = j.message_id and m.client_id = j.client_id
     where j.client_id = $1 and j.coalesced_into = $2 and not m.metadata ? 'unsentAt' limit 1`,
    [job.client_id, job.id])).rowCount);
}
