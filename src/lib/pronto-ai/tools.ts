import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { recordAuditLog } from "@/lib/audit";
import { hasStaffCapability, canViewBusinessConversation } from "@/lib/staff-permissions";
import { voicePresets, DOS_AND_DONTS_MAX } from "@/lib/self-serve/catalog";
import { getSettings, saveVoice, removeRule, SelfServeError } from "@/lib/self-serve/store";
import { addSource, updateSettings } from "@/lib/self-serve/settings";
import { handoverReason } from "@/lib/escalation-reasons";

// Pronto AI's tools. Read tools run during a chat turn; write tools are only
// proposed by the model and run when the owner confirms them, through the
// same functions (and permission checks) as the portal's own buttons.

export const readTools = ["list_waiting", "get_conversation", "search_rules", "find_gaps"] as const;
export const writeTools = [
  "add_rule",
  "add_dos_and_donts_line",
  "remove_rule",
  "set_brand_voice",
  "set_handover_emails",
] as const;
export type ReadTool = (typeof readTools)[number];
export type WriteTool = (typeof writeTools)[number];

/** What each tool does, as described to the model. */
export const toolCatalog: Record<ReadTool | WriteTool, string> = {
  list_waiting:
    "List conversations currently waiting for the business team (handed over or needing a reply), newest first.",
  get_conversation:
    "Read one of this business's conversations. id: the conversation id or a link containing it.",
  search_rules: "Find live business rules by topic or words. query: words to search for.",
  find_gaps:
    "List recent customer questions Pronto handed over because no rule covered them, to suggest missing rules.",
  add_rule:
    "Propose adding a business rule. text: the rule in the owner's words (one or a few short facts); label: a short source name.",
  add_dos_and_donts_line:
    "Propose adding one Do's and Don'ts line. text: e.g. 'Always hand over refund requests.' or 'Never mention our sister outlet.'",
  remove_rule: "Propose removing one business rule. id: the rule id from search_rules.",
  set_brand_voice: `Propose switching the brand voice to a preset. preset_id: one of ${voicePresets.map((p) => p.id).join(", ")}.`,
  set_handover_emails: "Propose turning handover emails on or off. enabled: true or false.",
};

export type ToolCall = {
  name: ReadTool | WriteTool;
  text: string | null;
  label: string | null;
  preset_id: string | null;
  enabled: boolean | null;
  id: string | null;
  query: string | null;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export async function runReadTool(user: SessionUser, call: ToolCall): Promise<unknown> {
  const clientId = user.clientId!;
  if (call.name === "get_conversation") {
    const id = call.id?.match(UUID)?.[0];
    if (!id) return { error: "Ask the owner for the conversation link; it contains the conversation id." };
    if (!(await canViewBusinessConversation(user, clientId)))
      return { error: "This account cannot view conversations." };
    const conversation = (
      await query<{ status: string; last_message_at: Date }>(
        "select status::text status,last_message_at from conversations where client_id=$1 and id=$2 and deleted_at is null",
        [clientId, id],
      )
    ).rows[0];
    if (!conversation) return { error: "No conversation with that id in this business." };
    const [messages, handover] = await Promise.all([
      query<{ sender_role: string; body: string; created_at: Date }>(
        `select sender_role::text sender_role,body,created_at from (select * from messages where client_id=$1 and conversation_id=$2
          order by created_at desc,id desc limit 20) recent order by created_at,id`,
        [clientId, id],
      ),
      query<{ reason_code: string | null }>(
        "select reason_code from escalations where client_id=$1 and conversation_id=$2 order by created_at desc limit 1",
        [clientId, id],
      ),
    ]);
    return {
      conversationId: id,
      link: `/client/conversations/${id}`,
      status: conversation.status,
      lastHandover: handover.rows[0] ? handoverReason(handover.rows[0].reason_code) : null,
      messages: messages.rows.map((m) => ({
        from: m.sender_role === "customer" ? "customer" : m.sender_role === "agent" ? "pronto" : "business team",
        text: m.body.slice(0, 600),
      })),
    };
  }
  if (call.name === "list_waiting") {
    if (!(await canViewBusinessConversation(user, clientId)))
      return { error: "This account cannot view conversations." };
    const rows = (
      await query<{ id: string; last_message_at: Date; body: string | null; reason_code: string | null }>(
        `select c.id,c.last_message_at,
            (select m.body from messages m where m.client_id=c.client_id and m.conversation_id=c.id and m.sender_role='customer'
              order by m.created_at desc,m.id desc limit 1) body,
            (select e.reason_code from escalations e where e.client_id=c.client_id and e.conversation_id=c.id
              order by e.created_at desc limit 1) reason_code
          from conversations c
         where c.client_id=$1 and c.deleted_at is null and (c.status='escalated' or c.owner_action_required)
         order by c.last_message_at desc limit 10`,
        [clientId],
      )
    ).rows;
    return {
      waiting: rows.length,
      conversations: rows.map((r) => ({
        link: `/client/conversations/${r.id}`,
        lastMessageAt: new Date(r.last_message_at).toISOString(),
        latestCustomerMessage: r.body?.slice(0, 200) ?? null,
        why: handoverReason(r.reason_code),
      })),
    };
  }
  if (call.name === "search_rules") {
    const words = (call.query ?? "").trim().slice(0, 200);
    const rows = (
      await query<{ id: string; text: string; source: string; checked: boolean }>(
        `select r.id,r.text,s.label source,r.checked from selfserve_rules r
          join selfserve_sources s on s.id=r.source_id and s.client_id=r.client_id
         where r.client_id=$1 and r.deleted_at is null and s.deleted_at is null
           and ($2='' or to_tsvector('simple',r.text) @@ websearch_to_tsquery('simple',$2) or r.text ilike '%'||$2||'%')
         order by s.created_at desc,r.position limit 8`,
        [clientId, words],
      )
    ).rows;
    return { rules: rows.map((r) => ({ id: r.id, text: r.text, source: r.source, live: r.checked })) };
  }
  // find_gaps
  if (!(await canViewBusinessConversation(user, clientId)))
    return { error: "This account cannot view conversations." };
  const rows = (
    await query<{ conversation_id: string; body: string; reason_code: string | null }>(
      `select e.conversation_id,m.body,e.reason_code from escalations e
        join messages m on m.id=e.message_id and m.client_id=e.client_id
       where e.client_id=$1 and e.created_at>=now()-interval '14 days'
         and e.reason_code in ('no_knowledge','no_relevant_knowledge','low_confidence','knowledge_conflict')
       order by e.created_at desc limit 10`,
      [clientId],
    )
  ).rows;
  return {
    uncoveredQuestions: rows.map((r) => ({
      question: r.body.slice(0, 300),
      reason: handoverReason(r.reason_code),
      link: `/client/conversations/${r.conversation_id}`,
    })),
  };
}

const writeArgs = {
  add_rule: z.object({
    text: z.string().trim().min(3).max(2000),
    label: z.string().trim().min(1).max(120).nullable().optional(),
  }),
  add_dos_and_donts_line: z.object({ text: z.string().trim().min(3).max(300) }),
  remove_rule: z.object({ id: z.uuid() }),
  set_brand_voice: z.object({
    preset_id: z.enum(voicePresets.map((p) => p.id) as [string, ...string[]]),
  }),
  set_handover_emails: z.object({ enabled: z.boolean() }),
} satisfies Record<WriteTool, z.ZodType>;

export type Proposal = { tool: WriteTool; args: Record<string, unknown>; summary: string };

/** Validates a proposed write and describes exactly what confirming will do. */
export async function describeWrite(
  user: SessionUser,
  tool: WriteTool,
  raw: Record<string, unknown>,
): Promise<Proposal> {
  const args = writeArgs[tool].parse(raw) as Record<string, unknown>;
  const clientId = user.clientId!;
  if (tool === "add_rule")
    return { tool, args, summary: `Add a business rule: “${args.text}”. Pronto will check it before it goes live.` };
  if (tool === "add_dos_and_donts_line")
    return { tool, args, summary: `Add to Do’s and Don’ts: “${String(args.text).replace(/^[-*•]\s*/, "")}”` };
  if (tool === "remove_rule") {
    const rule = (
      await query<{ text: string }>(
        "select text from selfserve_rules where client_id=$1 and id=$2 and deleted_at is null",
        [clientId, args.id],
      )
    ).rows[0];
    if (!rule) throw new SelfServeError("That rule no longer exists.", 404);
    return { tool, args, summary: `Remove the business rule: “${rule.text}”` };
  }
  if (tool === "set_brand_voice")
    return {
      tool,
      args,
      summary: `Switch your brand voice to ${voicePresets.find((p) => p.id === args.preset_id)!.name}.`,
    };
  return { tool, args, summary: `Turn handover emails ${args.enabled ? "on" : "off"}.` };
}

const capability = (tool: WriteTool) =>
  tool === "add_dos_and_donts_line" || tool === "set_handover_emails"
    ? "escalation.policy.manage"
    : "knowledge.approve";

/** Runs a write the owner confirmed. Returns a short confirmation. */
export async function runWriteTool(
  user: SessionUser,
  tool: WriteTool,
  raw: Record<string, unknown>,
): Promise<string> {
  const clientId = user.clientId!;
  if (!(await hasStaffCapability(user, clientId, capability(tool))))
    throw new SelfServeError("Your account does not have permission to make this change.", 403);
  const { args } = await describeWrite(user, tool, raw);
  const settings = await getSettings(clientId);
  if (!settings) throw new SelfServeError("Set up your workspace first.", 409);
  let message: string;
  if (tool === "add_rule") {
    await addSource(clientId, user.userId, {
      id: randomUUID(),
      type: "text",
      label: `Pronto AI: ${String(args.label ?? "added rule").slice(0, 120)}`,
      text: String(args.text),
    });
    message = "Rule added. Pronto is checking it now; it will show as live in Business rules shortly.";
  } else if (tool === "add_dos_and_donts_line") {
    const line = "- " + String(args.text).replace(/^[-*•]\s*/, "");
    const next = [settings.dos_and_donts.trim(), line].filter(Boolean).join("\n");
    if (next.length > DOS_AND_DONTS_MAX)
      throw new SelfServeError("Your Do’s and Don’ts list is full. Remove a line first.");
    await updateSettings(clientId, user.userId, { version: settings.version, dos_and_donts: next });
    message = "Added to your Do’s and Don’ts.";
  } else if (tool === "remove_rule") {
    await removeRule(clientId, user.userId, String(args.id), settings.version);
    message = "Rule removed.";
  } else if (tool === "set_brand_voice") {
    await saveVoice(clientId, user.userId, {
      version: settings.version,
      mode: "preset",
      preset_id: args.preset_id,
    });
    message = "Brand voice updated.";
  } else {
    await updateSettings(clientId, user.userId, {
      version: settings.version,
      owner_email_alerts: args.enabled,
    });
    message = args.enabled ? "Handover emails are on." : "Handover emails are off.";
  }
  await recordAuditLog({
    clientId,
    actorUserId: user.userId,
    action: "pronto_ai.action_confirmed",
    targetType: "client",
    targetId: clientId,
    metadata: { tool },
  });
  return message;
}
