import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { publicUrl } from "./env";
import { logWarn } from "./log";
import { activePerson, actorFor } from "./access";
import { sessionPerson } from "./session";
import { BoardError, personForToken, type BoardActor } from "./store";

export const boardJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Browser writes must come from the board's own pages. */
export function sameOrigin(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  const origin = request.headers.get("origin");
  return Boolean(origin) && origin === new URL(publicUrl()).origin;
}

/**
 * Who is calling: an agent with a personal key (Authorization: Bearer pbk_...),
 * or a signed-in person in the browser. Returns a response on failure.
 */
export async function boardCaller(
  request: Request,
  via: "api" | "mcp",
  options: { tokens?: boolean } = {},
): Promise<BoardActor | NextResponse> {
  const header = request.headers.get("authorization") ?? "";
  if (options.tokens !== false && /^bearer\s+/i.test(header)) {
    const personId = await personForToken(header.replace(/^bearer\s+/i, "").trim());
    const person = personId ? await activePerson(personId) : null;
    if (!person) return boardJson({ error: "Invalid or revoked key, or its owner has left the team group." }, 401);
    return actorFor(person, via);
  }
  if (request.method !== "GET" && !sameOrigin(request)) return boardJson({ error: "Cross-site request refused." }, 403);
  const person = await sessionPerson();
  if (!person) return boardJson({ error: "Sign in required." }, 401);
  return actorFor(person, "web");
}

export function boardFailure(error: unknown) {
  if (error instanceof BoardError) return boardJson({ error: error.message }, error.status);
  if (error instanceof ZodError)
    return boardJson({ error: error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") }, 400);
  if (error instanceof SyntaxError) return boardJson({ error: "Send a JSON body." }, 400);
  logWarn("board.request_failed", { error });
  return boardJson({ error: "The board could not do that." }, 500);
}
