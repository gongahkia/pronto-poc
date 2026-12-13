import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertSameOrigin } from "@/lib/http/csrf";
import { logInfo, logWarn } from "@/lib/logger";
import { selfServeUIEnabled } from "@/lib/self-serve/settings";
import { SelfServeError } from "@/lib/self-serve/store";
import { writeTools } from "@/lib/pronto-ai/tools";
import { runWriteTool } from "@/lib/pronto-ai/assistant";
import { HarnessToolError } from "@/lib/harness/run";

export const dynamic = "force-dynamic";

const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

// Runs a change the owner confirmed on a Pronto AI proposal card.
export async function POST(request: Request) {
  if (!selfServeUIEnabled()) return json({ error: "Pronto AI is not enabled." }, 404);
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "client" || !user.clientId)
    return json({ error: "A business membership is required." }, 403);
  enterTenantContext(user);
  try {
    const body = z
      .object({ tool: z.enum(writeTools), args: z.record(z.string(), z.unknown()) })
      .parse(await request.json());
    const message = await runWriteTool(user, body.tool, body.args);
    logInfo("pronto_ai.action_done", { clientId: user.clientId, tool: body.tool });
    return json({ ok: true, message });
  } catch (error) {
    if (error instanceof SelfServeError || error instanceof HarnessToolError)
      return json({ error: error.message }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return json({ error: "That change is no longer valid. Ask Pronto AI again." }, 400);
    logWarn("pronto_ai.action_failed", { clientId: user.clientId, error });
    return json({ error: "That change couldn’t be saved. Reload and try again." }, 503);
  }
}
