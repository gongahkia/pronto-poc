import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { enterTenantContext } from "@/lib/tenant-context";
import { consoleBusinesses } from "@/lib/operator-console";
export async function GET(request: Request) {
  const response = (body: unknown, status = 200) =>
    NextResponse.json(body, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  const actor = await getSessionUser();
  if (!actor) return response({ error: "Sign in required." }, 401);
  if (actor.role !== "operator")
    return response({ error: "Operator required." }, 403);
  if (!privatePilotEnabled()) return response({ error: "Unavailable." }, 404);
  enterTenantContext(actor);
  try {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    if (q.length > 100) return response({ error: "Search is too long." }, 400);
    const rows = await consoleBusinesses(actor, q);
    return response({
      businesses: rows.slice(0, 20).map(({ id, name }) => ({ id, name })),
    });
  } catch {
    return response({ error: "Business search unavailable." }, 503);
  }
}
