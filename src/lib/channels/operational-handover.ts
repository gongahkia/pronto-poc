import type { Queryable } from "@/lib/db";
import { logInfo } from "@/lib/logger";
import { enqueueStaffNotification } from "@/lib/staff-notifications";

/** Reason code for a message Pronto stopped processing (dead inbound job). */
export const OPERATIONAL_FAILURE_REASON = "operational_failure";
/** Reason code for a generated reply withheld after a configuration change. */
export const CONFIGURATION_CHANGED_REASON = "configuration_changed";

/**
 * Flags a person when automation can no longer answer a customer message.
 * The handover is silent: no holding reply is queued to the customer. The
 * conversation becomes human-owned, so later customer messages are stored and
 * skipped until an authorized release. Runs inside the caller's transaction.
 */
export async function openOperationalHandover(db: Queryable, input: {
  clientId: string;
  conversationId: string;
  customerMessageId: string;
  reasonCode: string;
  reasonDetail: string;
}): Promise<string | null> {
  const message = await db.query<{ id: string }>(
    `select id from messages where id = $1 and client_id = $2 and conversation_id = $3 and sender_role = 'customer'
     for update`,
    [input.customerMessageId, input.clientId, input.conversationId],
  );
  if (!message.rows[0]) return null;
  await db.query(
    `update conversations set status = 'escalated', ai_should_respond = false, owner_action_required = true,
       urgency = coalesce(urgency, 'long_term'), last_message_at = now()
     where id = $1 and client_id = $2`,
    [input.conversationId, input.clientId],
  );
  const existing = await db.query<{ id: string }>(
    `select id from escalations where client_id = $1 and conversation_id = $2 and message_id = $3
       and reason_code = $4 and status in ('open', 'claimed') order by created_at, id limit 1`,
    [input.clientId, input.conversationId, input.customerMessageId, input.reasonCode],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const escalation = await db.query<{ id: string }>(
    `insert into escalations (client_id, conversation_id, message_id, reason_code, reason_detail, confidence, allow_ai_followups)
     values ($1, $2, $3, $4, $5, 1, false) returning id`,
    [input.clientId, input.conversationId, input.customerMessageId, input.reasonCode, input.reasonDetail],
  );
  const escalationId = escalation.rows[0].id;
  await db.query(
    "insert into metric_events (client_id, event_type, value, metadata) values ($1, 'agent_escalated', 1, $2)",
    [input.clientId, { reasonCode: input.reasonCode, conversationId: input.conversationId }],
  );
  await enqueueStaffNotification(db, input.clientId, escalationId);
  logInfo("agent.operational_handover_created", { clientId: input.clientId, conversationId: input.conversationId,
    customerMessageId: input.customerMessageId, escalationId, reasonCode: input.reasonCode });
  return escalationId;
}
