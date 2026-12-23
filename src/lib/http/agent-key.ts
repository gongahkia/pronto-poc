import { NextResponse } from "next/server";

/**
 * Refuses an operator agent key on actions that need an operator signed in
 * through the browser:
 * - deciding who can sign in: a login made with a key would outlive the key, so
 *   revoking it wouldn't end access;
 * - deleting a business, which can't be undone.
 */
export function refuseAgentKey(request: Request, action = "add, invite or remove people"): NextResponse | null {
  if (!request.headers.has("authorization")) return null;
  return NextResponse.json({ error: `Agent keys can't ${action}. Sign in to Pronto Admin to do this.` },
    { status: 403, headers: { "Cache-Control": "no-store" } });
}
