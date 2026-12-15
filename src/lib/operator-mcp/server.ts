import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { logInfo } from "@/lib/logger";
import { adminTools } from "./tools";

// Pronto's ops MCP server for operator agent keys (Streamable HTTP, stateless,
// JSON responses only). Each POST carries one JSON-RPC message. The tools run
// as the key's operator, through the same functions and audit trail as the
// web admin. The team board has its own MCP server in the board app.

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
export type RpcReply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** Handles one JSON-RPC message. Returns null for notifications (no reply). */
export async function handleOperatorMcp(user: SessionUser, token: string, message: RpcMessage): Promise<RpcReply | null> {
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
        serverInfo: { name: "pronto-ops", version: "1.0.0" },
        instructions:
          `Pronto's admin, as ${user.name}. To triage, start with admin_overview, then get_business for the business involved, read_conversation (audited, give a reason) for the customer side, and service_log or connections for provider problems. Every change you make is audited under ${user.name}; say what you changed.`,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: Object.entries(adminTools).map(([name, tool]) => ({
          name,
          description: tool.description,
          inputSchema: z.toJSONSchema(tool.input, { io: "input" }),
        })),
      });
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      const tool = adminTools[name];
      if (!tool) return fail(-32602, `Unknown tool: ${name}`);
      try {
        const args = tool.input.parse(message.params?.arguments ?? {});
        logInfo("operator_mcp.tool", { actorUserId: user.userId, tool: name });
        const result = await tool.run({ user, token }, args as never);
        return ok({ content: [{ type: "text", text: JSON.stringify(result ?? { ok: true }, null, 2) }], isError: false });
      } catch (error) {
        const text = error instanceof z.ZodError
          ? error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")
          : error instanceof Error ? error.message : "That didn't work.";
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${message.method}`);
  }
}
