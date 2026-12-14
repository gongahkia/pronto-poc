import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { hasStaffCapability, canViewBusinessConversation, type StaffCapability } from "@/lib/staff-permissions";
import { voicePresets, DOS_AND_DONTS_MAX } from "@/lib/self-serve/catalog";
import { getSettings, saveVoice, removeRule, removeSource, SelfServeError } from "@/lib/self-serve/store";
import { addSource, retrySource, updateSettings } from "@/lib/self-serve/settings";
import { ownerExternalAlertsEnabled } from "@/lib/self-serve/alerts";
import { pilotSettings, setPilotPaused } from "@/lib/private-pilot";
import { listAgentChanges } from "@/lib/harness/run";
import { handoverReason, handoverWhy } from "@/lib/escalation-reasons";
import { HarnessToolError } from "@/lib/harness/run";
import type { HarnessContext, HarnessTool, ReadTool, ToolPermission, WriteTool } from "@/lib/harness/types";

// Pronto AI's tools on the shared harness. Read tools run during a chat turn;
// write tools are proposed by the model and run only when the owner confirms
// them, through the same functions (and permission checks) as the portal's
// own buttons. Every query is scoped to the session's business.

export const readTools = ["list_waiting", "get_conversation", "search_rules", "find_gaps", "list_sources", "connection_status", "recent_changes"] as const;
export const writeTools = [
  "add_rule",
  "add_dos_and_donts_line",
  "remove_dos_and_donts_line",
  "remove_rule",
  "set_brand_voice",
  "set_handover_emails",
  "add_source_url",
  "remove_source",
  "retry_source",
  "set_replies_paused",
] as const;
export type ReadToolName = (typeof readTools)[number];
export type WriteToolName = (typeof writeTools)[number];
export type { Proposal } from "@/lib/harness/types";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const user = (ctx: HarnessContext): SessionUser => {
  if (!ctx.user) throw new HarnessToolError("Sign in to continue.", 401);
  return ctx.user;
};
const viewConversations: ToolPermission = async ctx => Boolean(ctx.user) && canViewBusinessConversation(ctx.user!, ctx.clientId);
const member: ToolPermission = async ctx => ctx.user?.role === "client" && ctx.user.clientId === ctx.clientId;
const capability = (name: StaffCapability): ToolPermission => async ctx =>
  Boolean(ctx.user) && hasStaffCapability(ctx.user!, ctx.clientId, name);
const NO_CONVERSATIONS = "This account cannot view conversations.";

const listWaiting: ReadTool<Record<string, never>> = {
  name: "list_waiting", kind: "read",
  description: "List conversations currently waiting for the business team (handed over or needing a reply), newest first.",
  parameters: z.object({}), permission: viewConversations, deniedMessage: NO_CONVERSATIONS,
  async run(ctx) {
    const rows = (
      await query<{ id: string; last_message_at: Date; body: string | null; reason_code: string | null; reason_detail: string | null }>(
        `select c.id,c.last_message_at,
            (select m.body from messages m where m.client_id=c.client_id and m.conversation_id=c.id and m.sender_role='customer'
              order by m.created_at desc,m.id desc limit 1) body,
            (select e.reason_code from escalations e where e.client_id=c.client_id and e.conversation_id=c.id
              order by e.created_at desc limit 1) reason_code,
            (select e.reason_detail from escalations e where e.client_id=c.client_id and e.conversation_id=c.id
              order by e.created_at desc limit 1) reason_detail
          from conversations c
         where c.client_id=$1 and c.deleted_at is null and (c.status='escalated' or c.owner_action_required)
         order by c.last_message_at desc limit 10`,
        [ctx.clientId],
      )
    ).rows;
    return {
      waiting: rows.length,
      conversations: rows.map((r) => ({
        link: `/client/conversations/${r.id}`,
        lastMessageAt: new Date(r.last_message_at).toISOString(),
        latestCustomerMessage: r.body?.slice(0, 200) ?? null,
        why: handoverWhy(r.reason_code, r.reason_detail),
      })),
    };
  },
};

const getConversation: ReadTool<{ id: string }> = {
  name: "get_conversation", kind: "read",
  description: "Read one of this business's conversations.",
  parameters: z.object({ id: z.string().max(500).describe("The conversation id, or a link containing it.") }),
  permission: viewConversations, deniedMessage: NO_CONVERSATIONS,
  async run(ctx, args) {
    const id = args.id.match(UUID)?.[0];
    if (!id) return { error: "Ask the owner for the conversation link; it contains the conversation id." };
    const conversation = (
      await query<{ status: string; last_message_at: Date }>(
        "select status::text status,last_message_at from conversations where client_id=$1 and id=$2 and deleted_at is null",
        [ctx.clientId, id],
      )
    ).rows[0];
    if (!conversation) return { error: "No conversation with that id in this business." };
    const [messages, handover] = await Promise.all([
      query<{ sender_role: string; body: string; created_at: Date }>(
        `select sender_role::text sender_role,body,created_at from (select * from messages where client_id=$1 and conversation_id=$2
          order by created_at desc,id desc limit 20) recent order by created_at,id`,
        [ctx.clientId, id],
      ),
      query<{ reason_code: string | null; reason_detail: string | null }>(
        "select reason_code,reason_detail from escalations where client_id=$1 and conversation_id=$2 order by created_at desc limit 1",
        [ctx.clientId, id],
      ),
    ]);
    return {
      conversationId: id,
      link: `/client/conversations/${id}`,
      status: conversation.status,
      lastHandover: handover.rows[0] ? handoverWhy(handover.rows[0].reason_code, handover.rows[0].reason_detail) : null,
      messages: messages.rows.map((m) => ({
        from: m.sender_role === "customer" ? "customer" : m.sender_role === "agent" ? "pronto" : "business team",
        text: m.body.slice(0, 600),
      })),
    };
  },
};

const searchRules: ReadTool<{ query: string }> = {
  name: "search_rules", kind: "read",
  description: "Find live business rules by topic or words.",
  parameters: z.object({ query: z.string().max(500).describe("Words to search for; empty lists recent rules.") }),
  permission: member,
  async run(ctx, args) {
    const words = args.query.trim().slice(0, 200);
    const rows = (
      await query<{ id: string; text: string; source: string; checked: boolean }>(
        `select r.id,r.text,s.label source,r.checked from selfserve_rules r
          join selfserve_sources s on s.id=r.source_id and s.client_id=r.client_id
         where r.client_id=$1 and r.deleted_at is null and s.deleted_at is null
           and ($2='' or to_tsvector('simple',r.text) @@ websearch_to_tsquery('simple',$2) or r.text ilike '%'||$2||'%')
         order by s.created_at desc,r.position limit 8`,
        [ctx.clientId, words],
      )
    ).rows;
    return { rules: rows.map((r) => ({ id: r.id, text: r.text, source: r.source, live: r.checked })) };
  },
};

const findGaps: ReadTool<Record<string, never>> = {
  name: "find_gaps", kind: "read",
  description: "List recent customer questions Pronto handed over because no rule covered them, to suggest missing rules.",
  parameters: z.object({}), permission: viewConversations, deniedMessage: NO_CONVERSATIONS,
  async run(ctx) {
    const rows = (
      await query<{ conversation_id: string; body: string; reason_code: string | null }>(
        `select e.conversation_id,m.body,e.reason_code from escalations e
          join messages m on m.id=e.message_id and m.client_id=e.client_id
         where e.client_id=$1 and e.created_at>=now()-interval '14 days'
           and e.reason_code in ('no_knowledge','no_relevant_knowledge','low_confidence','knowledge_conflict')
         order by e.created_at desc limit 10`,
        [ctx.clientId],
      )
    ).rows;
    return {
      uncoveredQuestions: rows.map((r) => ({
        question: r.body.slice(0, 300),
        reason: handoverReason(r.reason_code),
        link: `/client/conversations/${r.conversation_id}`,
      })),
    };
  },
};

async function workspace(clientId: string) {
  const settings = await getSettings(clientId);
  if (!settings) throw new SelfServeError("Set up your workspace first.", 409);
  return settings;
}
const bullet = (text: string) => text.replace(/^[-*•]\s*/, "");

const addRule: WriteTool<{ text: string; label?: string | null }> = {
  name: "add_rule", kind: "write",
  description: "Propose adding a business rule (the owner confirms).",
  parameters: z.object({
    text: z.string().trim().min(3).max(2000).describe("The rule in the owner's words: one or a few short facts."),
    label: z.string().trim().min(1).max(120).nullable().optional().describe("A short source name."),
  }),
  permission: capability("knowledge.approve"),
  describe: async (_ctx, args) => `Add a business rule: “${args.text}”. Pronto will check it before it goes live.`,
  async apply(ctx, args) {
    await workspace(ctx.clientId);
    const sourceId = randomUUID();
    await addSource(ctx.clientId, user(ctx).userId, {
      id: sourceId, type: "text",
      label: `Pronto AI: ${String(args.label ?? "added rule").slice(0, 120)}`,
      text: args.text,
    });
    return { message: "Rule added. Pronto is checking it now; it will show as live in Business rules shortly.",
      undo: { tool: "remove_source", args: { id: sourceId }, summary: "Remove this added rule" } };
  },
};

const addDosAndDontsLine: WriteTool<{ text: string }> = {
  name: "add_dos_and_donts_line", kind: "write",
  description: "Propose adding one Do's and Don'ts line (the owner confirms). When the owner wants to handle or be alerted about a kind of enquiry themselves, propose an \"Always hand over ...\" line: a matching message is handed to them and they get an alert quoting the line.",
  parameters: z.object({
    text: z.string().trim().min(3).max(300)
      .describe("e.g. 'Always hand over refund requests.' or 'Never mention our sister outlet.'"),
  }),
  permission: capability("escalation.policy.manage"),
  describe: async (_ctx, args) => `Add to Do’s and Don’ts: “${bullet(args.text)}”`,
  async apply(ctx, args) {
    const settings = await workspace(ctx.clientId);
    const next = [settings.dos_and_donts.trim(), "- " + bullet(args.text)].filter(Boolean).join("\n");
    if (next.length > DOS_AND_DONTS_MAX)
      throw new SelfServeError("Your Do’s and Don’ts list is full. Remove a line first.");
    await updateSettings(ctx.clientId, user(ctx).userId, { version: settings.version, dos_and_donts: next });
    return { message: "Added to your Do’s and Don’ts.",
      undo: { tool: "remove_dos_and_donts_line", args: { text: bullet(args.text) }, summary: "Remove this line again" } };
  },
};

const removeRuleTool: WriteTool<{ id: string }> = {
  name: "remove_rule", kind: "write",
  description: "Propose removing one business rule (the owner confirms).",
  parameters: z.object({ id: z.uuid().describe("The rule id from search_rules.") }),
  permission: capability("knowledge.approve"),
  async describe(ctx, args) {
    const rule = (
      await query<{ text: string }>(
        "select text from selfserve_rules where client_id=$1 and id=$2 and deleted_at is null",
        [ctx.clientId, args.id],
      )
    ).rows[0];
    if (!rule) throw new HarnessToolError("That rule no longer exists.", 404);
    return `Remove the business rule: “${rule.text}”`;
  },
  async apply(ctx, args) {
    const settings = await workspace(ctx.clientId);
    await removeRule(ctx.clientId, user(ctx).userId, args.id, settings.version);
    return "Rule removed.";
  },
};

const setBrandVoice: WriteTool<{ preset_id: string }> = {
  name: "set_brand_voice", kind: "write",
  description: "Propose switching the brand voice to a preset (the owner confirms).",
  parameters: z.object({
    preset_id: z.enum(voicePresets.map((p) => p.id) as [string, ...string[]]).describe("The voice preset id."),
  }),
  permission: capability("knowledge.approve"),
  describe: async (_ctx, args) => `Switch your brand voice to ${voicePresets.find((p) => p.id === args.preset_id)!.name}.`,
  async apply(ctx, args) {
    const settings = await workspace(ctx.clientId);
    const previous = settings.voice.mode === "preset" && settings.voice.preset_id !== args.preset_id ? settings.voice.preset_id : null;
    await saveVoice(ctx.clientId, user(ctx).userId, { version: settings.version, mode: "preset", preset_id: args.preset_id });
    return { message: "Brand voice updated.", ...(previous ? { undo: { tool: "set_brand_voice", args: { preset_id: previous },
      summary: `Switch back to ${voicePresets.find((p) => p.id === previous)?.name ?? "the previous voice"}` } } : {}) };
  },
};

const setHandoverEmails: WriteTool<{ enabled: boolean }> = {
  name: "set_handover_emails", kind: "write",
  description: "Propose turning handover emails on or off (the owner confirms).",
  parameters: z.object({ enabled: z.boolean() }),
  // While owner alerts are dashboard-only, emails would not be sent, so the tool is unavailable.
  permission: async ctx => ownerExternalAlertsEnabled() && await capability("escalation.policy.manage")(ctx),
  deniedMessage: "Handover emails are off for every business for now: handovers wait in the dashboard's Conversations list.",
  describe: async (_ctx, args) => `Turn handover emails ${args.enabled ? "on" : "off"}.`,
  async apply(ctx, args) {
    const settings = await workspace(ctx.clientId);
    await updateSettings(ctx.clientId, user(ctx).userId, { version: settings.version, owner_email_alerts: args.enabled });
    return args.enabled ? "Handover emails are on." : "Handover emails are off.";
  },
};

const removeDosAndDontsLine: WriteTool<{ text: string }> = {
  name: "remove_dos_and_donts_line", kind: "write",
  description: "Propose removing one Do's and Don'ts line, quoted exactly as it appears (the owner confirms).",
  parameters: z.object({ text: z.string().trim().min(3).max(300).describe("The line's text, without the leading dash.") }),
  permission: capability("escalation.policy.manage"),
  async describe(ctx, args) {
    const lines = (await workspace(ctx.clientId)).dos_and_donts.split("\n").map(line => bullet(line.trim()));
    if (!lines.includes(bullet(args.text))) throw new HarnessToolError("That line is not in your Do’s and Don’ts.");
    return `Remove from Do’s and Don’ts: “${bullet(args.text)}”`;
  },
  async apply(ctx, args) {
    const settings = await workspace(ctx.clientId);
    const lines = settings.dos_and_donts.split("\n");
    const index = lines.findIndex(line => bullet(line.trim()) === bullet(args.text));
    if (index < 0) throw new HarnessToolError("That line is not in your Do’s and Don’ts.");
    lines.splice(index, 1);
    await updateSettings(ctx.clientId, user(ctx).userId, { version: settings.version, dos_and_donts: lines.join("\n") });
    return { message: "Removed from your Do’s and Don’ts.",
      undo: { tool: "add_dos_and_donts_line", args: { text: bullet(args.text) }, summary: "Add this line back" } };
  },
};

type SourceRow = { id: string; type: string; label: string; status: string; error: string | null; url: string | null };
async function source(clientId: string, id: string) {
  const row = (await query<SourceRow>(
    "select id,type,label,status,error,url from selfserve_sources where client_id=$1 and id=$2 and deleted_at is null", [clientId, id])).rows[0];
  if (!row) throw new HarnessToolError("That source was not found. Use list_sources for its id.");
  return row;
}

const listSources: ReadTool<Record<string, never>> = {
  name: "list_sources", kind: "read",
  description: "List the business's knowledge sources (text, pages and files Pronto learns rules from), with their status and why any failed.",
  parameters: z.object({}), permission: member,
  async run(ctx) {
    const rows = (await query<SourceRow & { created_at: Date }>(
      `select id,type,label,status,error,url,created_at from selfserve_sources
        where client_id=$1 and deleted_at is null order by created_at desc limit 30`, [ctx.clientId])).rows;
    return { sources: rows.map(r => ({ id: r.id, type: r.type, label: r.label, status: r.status,
      ...(r.status === "failed" ? { problem: (r.error ?? "Processing failed.").slice(0, 200) } : {}),
      ...(r.url ? { url: r.url } : {}), added: r.created_at.toISOString().slice(0, 10) })) };
  },
};

const addSourceUrl: WriteTool<{ url: string; label: string }> = {
  name: "add_source_url", kind: "write",
  description: "Propose adding a public web page (menu, FAQ, about page) as a knowledge source; Pronto reads it and suggests rules (the owner confirms).",
  parameters: z.object({
    url: z.url().max(2000).describe("A public http or https page."),
    label: z.string().trim().min(1).max(120).describe("A short name, such as 'Menu page'."),
  }),
  permission: capability("knowledge.approve"),
  async describe(_ctx, args) {
    const parsed = new URL(args.url);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password)
      throw new HarnessToolError("Use a public http or https page address.");
    return `Add the page ${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname} as a knowledge source (“${args.label}”). Pronto reads it and checks the rules before they go live.`;
  },
  async apply(ctx, args) {
    await workspace(ctx.clientId);
    const id = randomUUID();
    await addSource(ctx.clientId, user(ctx).userId, { id, type: "url", label: args.label, url: args.url });
    return { message: "Page added. Pronto is reading it; its rules show in Business rules when they're checked.",
      undo: { tool: "remove_source", args: { id }, summary: "Remove this page" } };
  },
};

const removeSourceTool: WriteTool<{ id: string }> = {
  name: "remove_source", kind: "write",
  description: "Propose removing one knowledge source and the rules that came from it (the owner confirms).",
  parameters: z.object({ id: z.uuid().describe("The source id from list_sources.") }),
  permission: capability("knowledge.approve"),
  describe: async (ctx, args) => `Remove the source “${(await source(ctx.clientId, args.id)).label}” and the rules that came from it.`,
  async apply(ctx, args) {
    const settings = await workspace(ctx.clientId);
    await source(ctx.clientId, args.id);
    await removeSource(ctx.clientId, user(ctx).userId, args.id, settings.version);
    return "Source removed.";
  },
};

const retrySourceTool: WriteTool<{ id: string }> = {
  name: "retry_source", kind: "write",
  description: "Propose processing a failed knowledge source again (the owner confirms).",
  parameters: z.object({ id: z.uuid().describe("A failed source's id from list_sources.") }),
  permission: capability("knowledge.approve"),
  async describe(ctx, args) {
    const row = await source(ctx.clientId, args.id);
    if (row.status !== "failed") throw new HarnessToolError("Only a failed source can be retried.");
    return `Try processing “${row.label}” again.`;
  },
  async apply(ctx, args) {
    await retrySource(ctx.clientId, user(ctx).userId, args.id);
    return "Pronto is processing it again.";
  },
};

const connectionStatus: ReadTool<Record<string, never>> = {
  name: "connection_status", kind: "read",
  description: "Check whether the business's Instagram is connected and whether Pronto's customer replies are on or paused.",
  parameters: z.object({}), permission: member,
  async run(ctx) {
    const [channels, pilot] = await Promise.all([
      query<{ name: string; status: string; last_health_status: string | null; last_health_check_at: Date | null; connection_state: string | null }>(
        `select name,status,last_health_status,last_health_check_at,settings->>'connectionState' connection_state
           from channels where client_id=$1 and kind='instagram' order by updated_at desc limit 3`, [ctx.clientId]),
      pilotSettings(ctx.clientId),
    ]);
    return {
      instagram: channels.rows.map(c => ({ account: c.name, active: c.status === "active",
        health: c.last_health_status ?? "not checked yet", connection: c.connection_state ?? null,
        lastChecked: c.last_health_check_at?.toISOString() ?? null })),
      replies: pilot ? (pilot.paused ? "paused" : "on") : "not set up",
      howToReconnect: "If Instagram is not connected or unhealthy, open Set up (/client/setup) and connect Instagram again with the professional account; then check Settings.",
    };
  },
};

const setRepliesPaused: WriteTool<{ paused: boolean }> = {
  name: "set_replies_paused", kind: "write",
  description: "Propose pausing or resuming all of Pronto's automatic customer replies for this business (the owner confirms).",
  parameters: z.object({ paused: z.boolean().describe("true to pause replies, false to resume.") }),
  permission: capability("channel.activate"),
  async describe(ctx, args) {
    const pilot = await pilotSettings(ctx.clientId);
    if (!pilot) throw new HarnessToolError("Replies for this business are managed by your Pronto contact.");
    if (pilot.paused === args.paused) throw new HarnessToolError(`Replies are already ${args.paused ? "paused" : "on"}.`);
    return args.paused
      ? "Pause all of Pronto’s customer replies. Messages waiting for a reply right now are skipped, so reply to those yourself."
      : "Turn Pronto’s customer replies back on for new messages.";
  },
  async apply(ctx, args) {
    try { await setPilotPaused(user(ctx), ctx.clientId, args.paused); }
    catch (error) { throw new HarnessToolError(error instanceof Error ? error.message : "Replies could not be changed."); }
    return { message: args.paused ? "Replies are paused." : "Replies are on again.",
      undo: { tool: "set_replies_paused", args: { paused: !args.paused }, summary: args.paused ? "Turn replies back on" : "Pause replies again" } };
  },
};

/** The audit action Pronto AI's confirmed changes are recorded under. */
export const PRONTO_AI_AUDIT_ACTION = "pronto_ai.action_confirmed";
const recentChanges: ReadTool<Record<string, never>> = {
  name: "recent_changes", kind: "read",
  description: "List the changes Pronto AI made for this business (newest first) and which can still be undone.",
  parameters: z.object({}), permission: member,
  async run(ctx) {
    const changes = await listAgentChanges({ auditAction: PRONTO_AI_AUDIT_ACTION }, ctx, 15);
    return { changes: changes.map(c => ({ what: c.summary, when: c.at.toISOString(), by: c.by,
      ...(c.undoneAt ? { undone: true } : c.undo ? { canUndo: c.undo.summary } : {}) })),
      note: "The owner can undo a change from the change list in Pronto AI." };
  },
};

export const prontoAiTools: HarnessTool[] = [
  listWaiting, getConversation, searchRules, findGaps, listSources, connectionStatus, recentChanges,
  addRule, addDosAndDontsLine, removeDosAndDontsLine, removeRuleTool, setBrandVoice, setHandoverEmails,
  addSourceUrl, removeSourceTool, retrySourceTool, setRepliesPaused,
];
