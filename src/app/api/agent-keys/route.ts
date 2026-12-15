import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { getSessionUser } from "@/lib/auth";
import { AgentKeyError, createAgentKey, listAgentKeys, revokeAgentKey } from "@/lib/agent-keys";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { enterTenantContext } from "@/lib/tenant-context";
import { logWarn } from "@/lib/logger";

// The signed-in operator's agent keys, for /admin/security. Browser session
// only: this route is outside /api/operator/, so an agent key signs nobody in
// here and can't mint more keys.
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), name: z.string() }),
  z.object({ action: z.literal("revoke"), id: z.uuid() }),
]);

async function operator(request: Request) {
  if (!privatePilotEnabled()) return json({ error: "Unavailable." }, 404);
  if (request.method !== "GET") {
    const csrf = assertSameOrigin(request);
    if (csrf) return csrf;
  }
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in required." }, 401);
  if (user.role !== "operator") return json({ error: "Operator access required." }, 403);
  enterTenantContext(user);
  return user;
}

function failure(error: unknown) {
  if (error instanceof AgentKeyError) return json({ error: error.message }, 400);
  if (error instanceof ZodError) return json({ error: "That request didn't look right." }, 400);
  logWarn("agent_keys.failed", { error });
  return json({ error: "That didn't work." }, 500);
}

export async function GET(request: Request) {
  const user = await operator(request);
  if (user instanceof Response) return user;
  try {
    return json({ keys: await listAgentKeys(user.userId) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  const user = await operator(request);
  if (user instanceof Response) return user;
  try {
    const body = input.parse(await request.json());
    if (body.action === "create") return json(await createAgentKey(user.userId, body.name), 201);
    await revokeAgentKey(user.userId, body.id);
    return json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
