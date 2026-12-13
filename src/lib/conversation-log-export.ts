import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { transaction, type Queryable } from "@/lib/db";
import { recordAuditLog } from "@/lib/audit";
import { assertConsoleOperator } from "@/lib/operator-console";
import { handoverReason } from "@/lib/escalation-reasons";

// Operator export of one business's conversations as anonymised Markdown, for
// pasting into a chat assistant to study outcomes, cost and pricing. Customer
// names, handles, emails and phone numbers are replaced; free-text names a
// customer types about themselves cannot all be caught, so treat the file as
// confidential.

export const conversationLogInput = z.object({
  clientId: z.uuid(),
  days: z.coerce.number().int().min(1).max(90).default(30),
  reason: z.string().trim().min(10).max(500),
});

const MAX_CONVERSATIONS = 300;
const MAX_MESSAGES_PER_CONVERSATION = 120;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?<![\w])(?:\+?\d[\d\s().-]{6,}\d)(?![\w])/g;
const HANDLE = /(?<![\w@])@[A-Za-z0-9._]{2,30}/g;

type ConversationRow = {
  id: string;
  channel_kind: string;
  status: string;
  created_at: Date;
  last_message_at: Date;
  customer_name: string | null;
  customer_handle: string | null;
};
type MessageRow = {
  conversation_id: string;
  sender_role: string;
  body: string;
  created_at: Date;
};
type EscalationRow = {
  conversation_id: string;
  reason_code: string | null;
  status: string;
  created_at: Date;
};
type UsageRow = {
  conversation_id: string;
  calls: string;
  input_tokens: string;
  output_tokens: string;
  cost: string | null;
};

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces contact details and the customer's own name or handle. */
export function anonymiseText(text: string, known: string[] = []) {
  let result = text;
  for (const value of known
    .map((v) => v.trim().replace(/^@/, ""))
    .filter((v) => v.length >= 3)
    .sort((a, b) => b.length - a.length))
    result = result.replace(
      new RegExp(`@?${escapeRegExp(value)}`, "gi"),
      "[customer]",
    );
  return result
    .replace(EMAIL, "[email]")
    .replace(PHONE, "[phone]")
    .replace(HANDLE, "[handle]")
    .replace(/\r\n?/g, "\n");
}

const roleLabel = (role: string) =>
  role === "customer"
    ? "Customer"
    : role === "agent"
      ? "Pronto"
      : role === "operator"
        ? "Business team"
        : "System";

const iso = (date: Date) => new Date(date).toISOString().replace(".000Z", "Z");

function outcome(
  messages: MessageRow[],
  escalations: EscalationRow[],
): string {
  const agent = messages.some((m) => m.sender_role === "agent");
  const team = messages.some((m) => m.sender_role === "operator");
  if (escalations.length)
    return team
      ? "Handed over; the business team replied"
      : "Handed over; no team reply recorded";
  if (agent) return team ? "Pronto answered; the team also replied" : "Pronto answered";
  return team ? "Business team answered" : "No reply recorded";
}

export async function buildConversationLog(
  db: Queryable,
  input: z.infer<typeof conversationLogInput>,
) {
  const business = (
    await db.query<{ name: string; slug: string }>(
      "select name,slug from clients where id=$1",
      [input.clientId],
    )
  ).rows[0];
  if (!business) throw new Error("Business not found.");
  const conversations = (
    await db.query<ConversationRow>(
      `select c.id,ch.kind::text channel_kind,c.status::text status,c.created_at,c.last_message_at,
        c.customer_name,c.customer_handle
       from conversations c join channels ch on ch.id=c.channel_id and ch.client_id=c.client_id
       where c.client_id=$1 and c.deleted_at is null and c.last_message_at>=now()-make_interval(days=>$2)
       order by c.last_message_at desc,c.id limit $3`,
      [input.clientId, input.days, MAX_CONVERSATIONS + 1],
    )
  ).rows;
  const truncated = conversations.length > MAX_CONVERSATIONS;
  const included = conversations.slice(0, MAX_CONVERSATIONS).reverse();
  const ids = included.map((c) => c.id);
  const [messages, escalations, usage, csat] = ids.length
    ? await Promise.all([
        db.query<MessageRow>(
          `select conversation_id,sender_role::text sender_role,body,created_at from (
             select m.*,row_number() over (partition by conversation_id order by created_at desc,id desc) n
             from messages m where m.client_id=$1 and m.conversation_id=any($2::uuid[])) recent
           where n<=$3 order by conversation_id,created_at,id`,
          [input.clientId, ids, MAX_MESSAGES_PER_CONVERSATION],
        ),
        db.query<EscalationRow>(
          `select conversation_id,reason_code,status::text status,created_at from escalations
           where client_id=$1 and conversation_id=any($2::uuid[]) order by created_at`,
          [input.clientId, ids],
        ),
        db.query<UsageRow>(
          `select conversation_id,count(*) calls,coalesce(sum(input_tokens),0) input_tokens,
             coalesce(sum(output_tokens),0) output_tokens,sum(estimated_cost_usd) cost
           from agent_usage_events where client_id=$1 and conversation_id=any($2::uuid[]) group by conversation_id`,
          [input.clientId, ids],
        ),
        db.query<{ conversation_id: string; score: number }>(
          `select conversation_id,score from csat_responses where client_id=$1 and conversation_id=any($2::uuid[])`,
          [input.clientId, ids],
        ),
      ]).then((r) => r.map((x) => x.rows))
    : [[], [], [], []];
  const by = <T extends { conversation_id: string }>(rows: T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows)
      map.set(row.conversation_id, [...(map.get(row.conversation_id) ?? []), row]);
    return map;
  };
  const messagesBy = by(messages as MessageRow[]);
  const escalationsBy = by(escalations as EscalationRow[]);
  const usageBy = new Map((usage as UsageRow[]).map((u) => [u.conversation_id, u]));
  const csatBy = by(csat as { conversation_id: string; score: number }[]);

  const totals = {
    customerMessages: 0,
    prontoReplies: 0,
    teamReplies: 0,
    handedOver: 0,
    answeredByPronto: 0,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cost: 0,
  };
  const reasons = new Map<string, number>();
  const sections: string[] = [];
  included.forEach((conversation, index) => {
    const list = messagesBy.get(conversation.id) ?? [];
    const handovers = escalationsBy.get(conversation.id) ?? [];
    const spend = usageBy.get(conversation.id);
    const known = [conversation.customer_name, conversation.customer_handle].filter(
      (v): v is string => Boolean(v),
    );
    totals.customerMessages += list.filter((m) => m.sender_role === "customer").length;
    totals.prontoReplies += list.filter((m) => m.sender_role === "agent").length;
    totals.teamReplies += list.filter((m) => m.sender_role === "operator").length;
    if (handovers.length) totals.handedOver++;
    else if (list.some((m) => m.sender_role === "agent")) totals.answeredByPronto++;
    for (const h of handovers) {
      const label = handoverReason(h.reason_code);
      reasons.set(label, (reasons.get(label) ?? 0) + 1);
    }
    if (spend) {
      totals.calls += Number(spend.calls);
      totals.inputTokens += Number(spend.input_tokens);
      totals.outputTokens += Number(spend.output_tokens);
      totals.cost += Number(spend.cost ?? 0);
    }
    const scores = (csatBy.get(conversation.id) ?? []).map((c) => c.score);
    sections.push(
      [
        `### Conversation ${index + 1} (Customer ${index + 1}, ${conversation.channel_kind})`,
        `- Started ${iso(conversation.created_at)}; last message ${iso(conversation.last_message_at)}; status ${conversation.status}`,
        `- Outcome: ${outcome(list, handovers)}`,
        ...(handovers.length
          ? [`- Handovers: ${handovers.map((h) => `${handoverReason(h.reason_code)} (${h.reason_code ?? "unknown"}, ${h.status})`).join("; ")}`]
          : []),
        ...(spend
          ? [`- AI usage: ${spend.calls} calls, ${Number(spend.input_tokens) + Number(spend.output_tokens)} tokens, est. US$${Number(spend.cost ?? 0).toFixed(4)}`]
          : []),
        ...(scores.length ? [`- Customer rating: ${scores.join(", ")}`] : []),
        "",
        ...list.map(
          (m) =>
            `[${iso(m.created_at)}] ${roleLabel(m.sender_role)}: ${anonymiseText(m.body, known).replace(/\n/g, "\n    ")}`,
        ),
        "",
      ].join("\n"),
    );
  });

  const count = included.length;
  const header = [
    `# Pronto conversation log: ${business.name}`,
    "",
    `Exported ${iso(new Date())} for the last ${input.days} days. ${count} conversations${truncated ? ` (the most recent ${MAX_CONVERSATIONS} only)` : ""}; up to ${MAX_MESSAGES_PER_CONVERSATION} recent messages each.`,
    "",
    "Customer names, handles, emails and phone numbers are replaced with placeholders. Pronto is an AI assistant that answers a restaurant's Instagram messages from the owner's business rules and silently hands a conversation to the business team when the rules don't cover it, the rules conflict, or the owner's Do's and Don'ts say so. \"Pronto\" lines are AI replies; \"Business team\" lines are the owner's own replies. Costs are estimates in US dollars.",
    "",
    "## Summary",
    `- Conversations: ${count}`,
    `- Answered by Pronto without a handover: ${count ? Math.round((totals.answeredByPronto / count) * 100) : 0}% (${totals.answeredByPronto})`,
    `- Handed over: ${totals.handedOver}`,
    `- Customer messages: ${totals.customerMessages}; Pronto replies: ${totals.prontoReplies}; business team replies: ${totals.teamReplies}`,
    `- AI calls: ${totals.calls}; tokens in/out: ${totals.inputTokens}/${totals.outputTokens}; est. cost US$${totals.cost.toFixed(4)}${count ? ` (US$${(totals.cost / count).toFixed(4)} per conversation)` : ""}`,
    ...(reasons.size
      ? ["- Handover reasons: " + [...reasons].sort((a, b) => b[1] - a[1]).map(([label, n]) => `${label} ${n}`).join("; ")]
      : []),
    "",
    "## Conversations",
    "",
  ].join("\n");
  return {
    slug: business.slug,
    markdown: header + sections.join("\n"),
    conversations: count,
    truncated,
  };
}

export async function exportConversationLog(actor: SessionUser, raw: unknown) {
  assertConsoleOperator(actor);
  const input = conversationLogInput.parse(raw);
  return transaction(async (db) => {
    const log = await buildConversationLog(db, input);
    await recordAuditLog(
      {
        clientId: input.clientId,
        actorUserId: actor.userId,
        action: "support.conversation_log_exported",
        targetType: "client",
        targetId: input.clientId,
        metadata: {
          reason: input.reason,
          days: input.days,
          conversations: log.conversations,
          truncated: log.truncated,
        },
      },
      db,
    );
    return log;
  });
}
