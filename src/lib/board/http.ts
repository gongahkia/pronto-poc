import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getSessionUser } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { enterTenantContext } from "@/lib/tenant-context";
import { logWarn } from "@/lib/logger";
import { BoardError, boardActorForToken, type BoardActor } from "./store";

export const boardJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * Who is calling the board: an agent with a personal access token
 * (Authorization: Bearer pbt_...), or a signed-in operator in the browser.
 * Browser writes must come from our own origin. Returns a response on failure.
 */
export async function boardCaller(
  request: Request,
  via: "api" | "mcp",
  options: { tokens?: boolean } = {},
): Promise<BoardActor | NextResponse> {
  if (!privatePilotEnabled()) return boardJson({ error: "Unavailable." }, 404);
  const header = request.headers.get("authorization") ?? "";
  if (options.tokens !== false && /^bearer\s+/i.test(header)) {
    const actor = await boardActorForToken(header.replace(/^bearer\s+/i, "").trim(), via);
    if (!actor) return boardJson({ error: "Invalid or revoked token." }, 401);
    enterTenantContext({ role: "operator", clientId: null });
    return actor;
  }
  if (request.method !== "GET") {
    const csrf = assertSameOrigin(request);
    if (csrf) return csrf;
  }
  const user = await getSessionUser();
  if (!user) return boardJson({ error: "Sign in required." }, 401);
  if (user.role !== "operator") return boardJson({ error: "Operator access required." }, 403);
  enterTenantContext(user);
  return { userId: user.userId, name: user.name, via: "web" };
}

export function boardFailure(error: unknown) {
  if (error instanceof BoardError) return boardJson({ error: error.message }, error.status);
  if (error instanceof ZodError)
    return boardJson({ error: error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") }, 400);
  if (error instanceof SyntaxError) return boardJson({ error: "Send a JSON body." }, 400);
  logWarn("board.request_failed", { error });
  return boardJson({ error: "The board could not do that." }, 500);
}
