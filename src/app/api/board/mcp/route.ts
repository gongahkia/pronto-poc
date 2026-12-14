import { NextResponse } from "next/server";
import { boardCaller, boardJson } from "@/lib/board/http";
import { handleBoardMcp } from "@/lib/board/mcp";
import { logWarn } from "@/lib/logger";

// MCP endpoint for agents (Claude Code, Codex, Cursor...): Streamable HTTP,
// stateless, JSON responses. Authenticate with a board personal access token:
//   Authorization: Bearer pbt_...
export async function POST(request: Request) {
  const actor = await boardCaller(request, "mcp");
  if (actor instanceof Response) return actor;
  let message;
  try {
    message = await request.json();
  } catch {
    return boardJson({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }, 400);
  }
  if (Array.isArray(message))
    return boardJson({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one message per request." } }, 400);
  try {
    const token = request.headers.get("authorization")?.replace(/^bearer\s+/i, "").trim();
    const reply = await handleBoardMcp(actor, message, { token });
    return reply ? boardJson(reply) : new NextResponse(null, { status: 202 });
  } catch (error) {
    logWarn("board.mcp_failed", { error });
    return boardJson({ jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32603, message: "Internal error." } }, 500);
  }
}

// No server-to-client stream and no sessions.
export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
export function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
