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
      "Start here when triaging. Queue counts, worker freshness, unacknowledged errors, every stopped job across businesses (with why it stopped) and queued work.",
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
  admin_api: {
    description:
      "Call any admin API route as yourself, for things the other tools don't cover: e.g. POST /api/operator/errors/{id}/acknowledge, POST /api/operator/inbound-jobs/{id}/retry (form clientId), GET /api/operator/channel-health, /api/operator/private-pilot, /api/operator/staff-configuration, /api/operator/knowledge, /api/operator/agent-config, /api/operator/channels, /api/operator/clients/{id}/users. Paths must start with /api/operator/ or /api/escalations. Send json for JSON routes or form for form routes. Actions that need an authenticator code (erasing customer data, creating operators) are refused.",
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
