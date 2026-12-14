import { z } from "zod";
import {
  BOARD_STATUSES,
  cardPatchInput,
  cardRef,
  createCard,
  deleteCard,
  getCard,
  listCards,
  listPeople,
  newCardInput,
  updateCard,
  type BoardActor,
} from "./store";
import { adminTools, type AdminContext } from "./admin-tools";
import { logInfo } from "@/lib/logger";

// A small, stateless MCP server (Streamable HTTP, JSON responses only) exposing
// the team board as tools. Each POST carries one JSON-RPC message.

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const ref = cardRef.describe("Card number (e.g. 12 or \"#12\") or card id.");

type Tool = { description: string; input: z.ZodObject; run: (actor: BoardActor, args: never) => Promise<unknown> };
const tools: Record<string, Tool> = {
  list_cards: {
    description: "List board cards, optionally filtered by status (todo, doing, done) or assignee (name, email or Telegram username). Done shows the 50 most recent.",
    input: z.object({ status: z.enum(BOARD_STATUSES).optional(), assignee: z.string().optional() }),
    run: (_actor, args: { status?: (typeof BOARD_STATUSES)[number]; assignee?: string }) => listCards(args),
  },
  get_card: {
    description: "Get one card by number or id.",
    input: z.object({ card: ref }),
    run: (_actor, args: { card: string | number }) => getCard(args.card),
  },
  create_card: {
    description: "Create a card. assignee is an operator's name, email or Telegram username; dueDate is YYYY-MM-DD.",
    input: newCardInput,
    run: (actor, args: unknown) => createCard(actor, args),
  },
  update_card: {
    description: "Change a card: title, description, status (todo, doing, done), assignee (null to clear) or dueDate (YYYY-MM-DD, null to clear).",
    input: cardPatchInput.omit({ position: true }).extend({ card: ref }),
    run: (actor, args: { card: string | number } & Record<string, unknown>) => {
      const { card, ...patch } = args;
      return updateCard(actor, card, patch);
    },
  },
  delete_card: {
    description: "Delete a card (it disappears from the board).",
    input: z.object({ card: ref }),
    run: (actor, args: { card: string | number }) => deleteCard(actor, args.card),
  },
  list_people: {
    description: "List the operators that cards can be assigned to.",
    input: z.object({}),
    run: async () => (await listPeople()).map(({ id, name, telegramUsername }) => ({ id, name, telegramUsername })),
  },
};

// Board tools for every key; admin tools only for keys with admin access.
function toolsFor(actor: BoardActor): Record<string, Pick<Tool, "description" | "input" | "run">> {
  return actor.admin ? { ...tools, ...(adminTools as unknown as Record<string, Tool>) } : tools;
}
function adminContext(actor: BoardActor, token: string | undefined): AdminContext {
  if (!token) throw new Error("Admin tools need an agent key.");
  return { token, user: { userId: actor.userId, name: actor.name, email: actor.email ?? "", role: "operator", clientId: null } };
}

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
export type RpcReply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** Handles one JSON-RPC message. Returns null for notifications (no reply). */
export async function handleBoardMcp(actor: BoardActor, message: RpcMessage, options: { token?: string } = {}): Promise<RpcReply | null> {
  const id = message.id ?? null;
  const ok = (result: unknown): RpcReply => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, text: string): RpcReply => ({ jsonrpc: "2.0", id, error: { code, message: text } });
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return fail(-32600, "Invalid request.");
  if (message.id === undefined) return null; // notifications/initialized and friends
  switch (message.method) {
    case "initialize": {
      const asked = String(message.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "pronto-board", version: "1.0.0" },
        instructions:
          "Pronto's internal team board (kanban). Cards have a number, title, description, status (todo, doing, done), assignee and due date. Use list_people to see who can be assigned." +
          (actor.admin
            ? " This key also has admin access: you act as " + actor.name + " in the Pronto admin. To triage, start with admin_overview, then get_business for the business involved, read_conversation (audited, give a reason) for the customer side, and service_log or connections for provider problems. Every change you make is audited under " + actor.name + "; say what you changed."
            : ""),
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: Object.entries(toolsFor(actor)).map(([name, tool]) => ({
          name,
          description: tool.description,
          inputSchema: z.toJSONSchema(tool.input, { io: "input" }),
        })),
      });
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      const tool = toolsFor(actor)[name];
      if (!tool) return fail(-32602, `Unknown tool: ${name}`);
      const admin = name in adminTools;
      try {
        const args = tool.input.parse(message.params?.arguments ?? {});
        if (admin) logInfo("board.admin_tool", { actorUserId: actor.userId, tool: name });
        const result = admin
          ? await adminTools[name].run(adminContext(actor, options.token), args as never)
          : await tool.run(actor, args as never);
        return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: false });
      } catch (error) {
        const text = error instanceof z.ZodError
          ? error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")
          : error instanceof Error && (error.name === "BoardError" || admin) ? error.message : "The board could not do that.";
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${message.method}`);
  }
}
