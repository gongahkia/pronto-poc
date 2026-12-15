import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { logWarn } from "@/lib/logger";
import { handleOperatorMcp } from "@/lib/operator-mcp/server";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { enterTenantContext } from "@/lib/tenant-context";

// Ops MCP endpoint for agents (Claude Code, Codex...): Streamable HTTP,
// stateless, JSON responses. Authenticate with an operator agent key from
// /admin/security:  Authorization: Bearer pbt_...
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  if (!privatePilotEnabled()) return json({ error: "Unavailable." }, 404);
  const token = /^bearer\s+(pbt_\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  if (!token) return json({ error: "Send an agent key: Authorization: Bearer pbt_..." }, 401);
  // The proxy marks /api/operator/ requests that carry a key, so this signs in the key's operator.
  const user = await getSessionUser();
  if (!user || user.role !== "operator") return json({ error: "Invalid or revoked agent key." }, 401);
  enterTenantContext(user);
  let message;
  try {
    message = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }, 400);
  }
  if (Array.isArray(message)) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one message per request." } }, 400);
  try {
    const reply = await handleOperatorMcp(user, token, message);
    return reply ? json(reply) : new NextResponse(null, { status: 202 });
  } catch (error) {
    logWarn("operator_mcp.failed", { error });
    return json({ jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32603, message: "Internal error." } }, 500);
  }
}

// No server-to-client stream and no sessions.
export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
export function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
