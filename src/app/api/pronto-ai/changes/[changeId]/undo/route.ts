import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertSameOrigin } from "@/lib/http/csrf";
import { logInfo, logWarn } from "@/lib/logger";
import { selfServeUIEnabled } from "@/lib/self-serve/settings";
import { SelfServeError } from "@/lib/self-serve/store";
import { undoProntoAiChange } from "@/lib/pronto-ai/assistant";
import { HarnessToolError } from "@/lib/harness/run";

export const dynamic = "force-dynamic";

const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

// Undoes one of Pronto AI's changes after the owner confirms in the change list.
export async function POST(request: Request, { params }: { params: Promise<{ changeId: string }> }) {
  if (!selfServeUIEnabled()) return json({ error: "Pronto AI is not enabled." }, 404);
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "client" || !user.clientId)
    return json({ error: "A business membership is required." }, 403);
  enterTenantContext(user);
  try {
    const changeId = z.uuid().parse((await params).changeId);
    const message = await undoProntoAiChange(user, changeId);
    logInfo("pronto_ai.change_undone", { clientId: user.clientId, changeId });
    return json({ ok: true, message });
  } catch (error) {
    if (error instanceof SelfServeError || error instanceof HarnessToolError)
      return json({ error: error.message }, error.status);
    if (error instanceof z.ZodError) return json({ error: "That change was not found." }, 404);
    logWarn("pronto_ai.undo_failed", { clientId: user.clientId, error });
    return json({ error: "That change couldn’t be undone. Reload and try again." }, 503);
  }
}
