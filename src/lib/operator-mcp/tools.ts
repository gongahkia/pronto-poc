import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { appBaseUrl } from "@/lib/env";
import {
  consoleAction,
  consoleAttention,
  consoleBusiness,
  consoleBusinesses,
  consoleConnections,
  consoleInference,
  consoleOperations,
  consoleServiceLog,
  consoleWork,
  readSupportTranscript,
} from "@/lib/operator-console";
import { getChatRetention, MAX_RETENTION_DAYS, MIN_RETENTION_DAYS, setChatRetention } from "@/lib/chat-retention";
import { query } from "@/lib/db";
import { handoverWhy } from "@/lib/escalation-reasons";
import { UNCOVERED_REASONS } from "@/lib/pronto-ai/notices";
import { OPS_CHANGE_TOOLS, listOpsChanges, makeOpsChange, opsChangeHelp, previewOpsChange, undoOpsChange } from "./changes";

// Ops tools for operator agent keys (served by /api/operator/mcp). They run as the key's operator,
// through the same functions (and audit trail) as the web admin.

export type AdminContext = { user: SessionUser; token: string };
type AdminTool = { description: string; input: z.ZodObject; run: (ctx: AdminContext, args: never) => Promise<unknown> };

const clientId = z.uuid().describe("Business id (from list_businesses).");

// Routes the admin_api tool may call. Everything else (sign-in, MFA, webhooks) is off limits.
const API_PREFIXES = ["/api/operator/", "/api/escalations"];

export const adminTools: Record<string, AdminTool> = {
  admin_overview: {
    description:
      "Start here when triaging. Queue counts, worker freshness, the AI account's daily requests left (shared by every business), unacknowledged errors, every stopped job across businesses (with why it stopped) and queued work.",
    input: z.object({}),
    run: async ({ user }) => {
      const [operations, attention, work] = await Promise.all([
        consoleOperations(user),
        consoleAttention(user),
        consoleWork(user),
      ]);
      return { operations, attention, work };
    },
  },
  list_businesses: {
    description: "List businesses with pause state, daily limits, usage today, connections and how many items need attention.",
    input: z.object({ search: z.string().max(100).optional(), page: z.number().int().min(1).optional() }),
    run: ({ user }, args: { search?: string; page?: number }) => consoleBusinesses(user, args.search ?? "", args.page ?? 1),
  },
  get_business: {
    description:
      "One business in full: settings, onboarding, usage, connections, staff, and its queued and stopped work (each stopped item says why and has a conversation id when there is one).",
    input: z.object({ clientId }),
    run: async ({ user }, args: { clientId: string }) => {
      const [business, work] = await Promise.all([consoleBusiness(user, args.clientId), consoleWork(user, args.clientId)]);
      return { ...business, work };
    },
  },
  chat_retention: {
    description: "How many days a business keeps customer chats before they are deleted, whether that is Pronto's default, and whether Pronto has locked it.",
    input: z.object({ clientId }),
    run: async (_ctx, args: { clientId: string }) => getChatRetention(args.clientId),
  },
  set_chat_retention: {
    description:
      "Set how many days a business keeps customer chats (30 to 730; null for Pronto's default). Older chats are permanently deleted, starting 24 hours after the change. locked true stops the business changing it. Confirm with your user first.",
    input: z.object({ clientId, days: z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS).nullable(), locked: z.boolean().optional() }),
    run: ({ user }, { clientId, ...value }: { clientId: string; days: number | null; locked?: boolean }) => setChatRetention(user, clientId, value),
  },
  service_log: {
    description: "Recent service events (errors, deliveries, setup changes, operator actions) without message payloads.",
    input: z.object({}),
    run: ({ user }) => consoleServiceLog(user),
  },
  connections: {
    description: "Instagram and other channel connections for every business: state, last check, last incoming message, last delivered reply.",
    input: z.object({}),
    run: ({ user }) => consoleConnections(user),
  },
  ai_usage: {
    description: "AI provider calls, token usage and failures across businesses.",
    input: z.object({}),
    run: ({ user }) => consoleInference(user),
  },
  read_conversation: {
    description:
      "Read one customer conversation (messages and owner notes). Holds real customer messages: every read is audited under your name with the reason you give.",
    input: z.object({
      clientId,
      conversationId: z.uuid(),
      reason: z.string().min(10).max(500).describe("Why you need it, e.g. 'Diagnosing stopped staff alert 5c7a19ed'."),
    }),
    run: ({ user }, args: unknown) => readSupportTranscript(user, args),
  },
  work_action: {
    description:
      "Act on one stopped or queued item, as in the admin. retry_outbound (failed reply), resolve_uncertain (resolution sent|dead: you confirmed in Instagram whether it arrived), retry_staff (dead or uncertain staff alert; note says what you checked or fixed), dismiss (kind inbound|outbound|staff; stops it counting as stopped, nothing is resent), retry_source (failed knowledge upload), pause (pause a business's replies), set_owner_chat_first (enabled true|false). Incoming-message retries go through admin_api: POST /api/operator/inbound-jobs/{id}/retry with form {clientId}.",
    input: z.object({
      action: z.enum(["retry_outbound", "resolve_uncertain", "retry_staff", "dismiss", "retry_source", "pause", "set_owner_chat_first"]),
      clientId,
      id: z.uuid().optional(),
      kind: z.enum(["inbound", "outbound", "staff"]).optional(),
      resolution: z.enum(["sent", "dead"]).optional(),
      note: z.string().max(500).optional(),
      enabled: z.boolean().optional(),
    }),
    run: async ({ user }, args: unknown) => (await consoleAction(user, args)) ?? { ok: true },
  },
  business_rules: {
    description:
      "A business's rules: each source (text, file or web page) with its state, and its rules (live once checked), plus open conflicts between rules. Optional words narrow the rules.",
    input: z.object({ clientId, search: z.string().max(200).optional() }),
    run: async (_ctx, args: { clientId: string; search?: string }) => {
      const words = args.search?.trim() ?? "";
      const [sources, rules, conflicts] = await Promise.all([
        query<{ id: string; type: string; label: string; status: string; error: string | null; created_at: Date }>(
          `select id,type,label,status,error,created_at from selfserve_sources
            where client_id=$1 and deleted_at is null order by created_at desc limit 50`, [args.clientId]),
        query<{ id: string; source_id: string; text: string; checked: boolean; topic: string | null }>(
          `select r.id,r.source_id,r.text,r.checked,r.topic from selfserve_rules r
             join selfserve_sources s on s.id=r.source_id and s.client_id=r.client_id
            where r.client_id=$1 and r.deleted_at is null and s.deleted_at is null
              and ($2='' or r.text ilike '%'||$2||'%' or to_tsvector('simple',r.text) @@ websearch_to_tsquery('simple',$2))
            order by s.created_at desc,r.position limit 200`, [args.clientId, words]),
        query<{ a: string; b: string; explanation: string | null }>(
          `select rule_a a,rule_b b,explanation from selfserve_conflicts
            where client_id=$1 and status='open' limit 50`, [args.clientId]),
      ]);
      return {
        sources: sources.rows.map((src) => ({ ...src, rules: rules.rows.filter((r) => r.source_id === src.id)
          .map((r) => ({ id: r.id, text: r.text, live: r.checked, topic: r.topic })) })).filter((src) => !words || src.rules.length),
        openConflicts: conflicts.rows,
      };
    },
  },
  handover_reasons: {
    description:
      "Why Pronto handed chats to the team, counted by reason, per day and in total, for one business or all. No customer text.",
    input: z.object({ clientId: clientId.optional(), days: z.number().int().min(1).max(60).optional() }),
    run: async (_ctx, args: { clientId?: string; days?: number }) => {
      const rows = (await query<{ day: string; reason_code: string | null; count: number }>(
        `select to_char(date_trunc('day',created_at at time zone 'Asia/Singapore'),'YYYY-MM-DD') as day,reason_code,count(*)::int count
           from escalations where ($1::uuid is null or client_id=$1) and created_at>=now()-make_interval(days=>$2)
          group by 1,2 order by 1 desc,3 desc`, [args.clientId ?? null, args.days ?? 14])).rows;
      const totals = new Map<string, number>();
      for (const row of rows) totals.set(row.reason_code ?? "none", (totals.get(row.reason_code ?? "none") ?? 0) + row.count);
      return {
        totals: [...totals].sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, why: handoverWhy(code === "none" ? null : code, null), count })),
        byDay: rows,
      };
    },
  },
  uncovered_questions: {
    description:
      "Gaps in a business's rules: topics customers asked about that no rule covered, grouped by Pronto AI's gap finder (how many customers, since when, whether the owner was told), plus how many uncovered handovers there were recently. No customer text.",
    input: z.object({ clientId }),
    run: async (_ctx, args: { clientId: string }) => {
      const [gaps, recent] = await Promise.all([
        query(`select id,summary,status,customer_count customers,question_count questions,first_seen,last_seen,notified_at raised_in_chat
                 from pronto_ai_gaps where client_id=$1 order by status='open' desc,last_seen desc limit 30`, [args.clientId]),
        query<{ count: number }>(`select count(*)::int count from escalations where client_id=$1 and reason_code=any($2::text[])
                 and created_at>=now()-interval '14 days'`, [args.clientId, UNCOVERED_REASONS]),
      ]);
      return { gaps: gaps.rows, uncoveredHandoversLast14Days: recent.rows[0].count };
    },
  },
  ai_usage_history: {
    description: "AI calls and tokens per day and purpose (customer replies, triage, Pronto AI, rule checking, gap finding), for one business or all.",
    input: z.object({ clientId: clientId.optional(), days: z.number().int().min(1).max(60).optional() }),
    run: async (_ctx, args: { clientId?: string; days?: number }) => ({
      byDay: (await query(
        `select to_char(date_trunc('day',created_at at time zone 'Asia/Singapore'),'YYYY-MM-DD') as day,
                coalesce(metadata->>'purpose',operation) purpose,count(*)::int calls,
                sum(input_tokens)::int input_tokens,sum(output_tokens)::int output_tokens
           from agent_usage_events where ($1::uuid is null or client_id=$1) and created_at>=now()-make_interval(days=>$2)
          group by 1,2 order by 1 desc,3 desc`, [args.clientId ?? null, args.days ?? 7])).rows,
    }),
  },
  change_setup: {
    description:
      `Change a business's setup as yourself: audited, listed by list_setup_changes and undoable with undo_setup_change. Run it with preview true first and show the user what it would do; make the change only after they agree. Changes: ${opsChangeHelp()}`,
    input: z.object({
      clientId,
      change: z.enum(OPS_CHANGE_TOOLS),
      args: z.record(z.string(), z.unknown()).describe("The change's arguments, e.g. {text} for add_rule or {id} for remove_rule (ids from business_rules)."),
      preview: z.boolean().describe("true: say what it would do and change nothing."),
    }),
    run: ({ user }, args: { clientId: string; change: string; args: Record<string, unknown>; preview: boolean }) =>
      args.preview ? previewOpsChange(user, args.clientId, args.change, args.args) : makeOpsChange(user, args.clientId, args.change, args.args),
  },
  list_setup_changes: {
    description: "Setup changes operators made for a business through change_setup, newest first, with any undo still available.",
    input: z.object({ clientId }),
    run: ({ user }, args: { clientId: string }) => listOpsChanges(user, args.clientId),
  },
  undo_setup_change: {
    description: "Undo one change from list_setup_changes (once). Audited like the change itself.",
    input: z.object({ clientId, changeId: z.uuid() }),
    run: ({ user }, args: { clientId: string; changeId: string }) => undoOpsChange(user, args.clientId, args.changeId),
  },
  admin_api: {
    description:
      "Call any admin API route as yourself, for things the other tools don't cover: e.g. POST /api/operator/errors/{id}/acknowledge, POST /api/operator/inbound-jobs/{id}/retry (form clientId), GET /api/operator/channel-health, /api/operator/private-pilot, /api/operator/staff-configuration, /api/operator/knowledge, /api/operator/agent-config, /api/operator/channels. Paths must start with /api/operator/ or /api/escalations. Send json for JSON routes or form for form routes. Actions that need an authenticator code (erasing customer data, creating operators) are refused. So are adding, inviting or removing people, changing staff permissions, password reset links and deleting a business: the operator does those in the admin.",
    input: z.object({
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
      path: z.string().max(300),
      json: z.record(z.string(), z.unknown()).optional(),
      form: z.record(z.string(), z.string()).optional(),
    }),
    run: (ctx, args: { method: string; path: string; json?: Record<string, unknown>; form?: Record<string, string> }) =>
      callAdminApi(ctx, args),
  },
};

export async function callAdminApi(
  ctx: AdminContext,
  args: { method: string; path: string; json?: Record<string, unknown>; form?: Record<string, string> },
) {
  const base = new URL(appBaseUrl());
  const url = new URL(args.path, base);
  if (url.origin !== base.origin || !API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix)) || url.pathname.includes(".."))
    throw new AdminToolError("Only /api/operator/ and /api/escalations routes can be called.");
  const headers: Record<string, string> = { Authorization: `Bearer ${ctx.token}`, Accept: "application/json" };
  let body: BodyInit | undefined;
  if (args.json) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(args.json);
  } else if (args.form) body = new URLSearchParams(args.form);
  const response = await fetch(url, { method: args.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    if (text.length > 4000) data = `${text.slice(0, 4000)}…`;
  }
  return { status: response.status, data };
}

export class AdminToolError extends Error {
  name = "AdminToolError";
}
