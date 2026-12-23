import { NextResponse } from "next/server";

/**
 * Refuses an operator agent key on routes that decide who can sign in. A login
 * made with a key would outlive the key, so revoking it wouldn't end access.
 * These need an operator signed in through the browser.
 */
export function refuseAgentKey(request: Request): NextResponse | null {
  if (!request.headers.has("authorization")) return null;
  return NextResponse.json({ error: "Agent keys can't add, invite or remove people. Sign in to Pronto Admin to do this." },
    { status: 403, headers: { "Cache-Control": "no-store" } });
}
