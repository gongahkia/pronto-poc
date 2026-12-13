import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { logWarn } from "@/lib/logger";
import { exportConversationLog } from "@/lib/conversation-log-export";

export const dynamic = "force-dynamic";

// Downloads one business's anonymised conversations as Markdown. Needs a
// written reason, which is kept in the audit log with the export's size.
export async function POST(
  request: Request,
  context: { params: Promise<{ clientId: string }> },
) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const actor = await getSessionUser();
  const error = (message: string, status: number) =>
    NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
  if (!actor) return error("Sign in required.", 401);
  if (actor.role !== "operator") return error("Operator access required.", 403);
  if (!privatePilotEnabled()) return error("Unavailable.", 404);
  enterTenantContext(actor);
  const { clientId } = await context.params;
  try {
    const form = await request.formData();
    const log = await exportConversationLog(actor, {
      clientId,
      days: form.get("days") ?? undefined,
      reason: form.get("reason"),
    });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(log.markdown, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${log.slug}-conversations-${day}.md"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (cause) {
    if (cause instanceof z.ZodError)
      return error("Give a reason of at least 10 characters and a period of 1 to 90 days.", 400);
    if (cause instanceof Error && cause.message === "Business not found.") return error(cause.message, 404);
    logWarn("operator.conversation_log_failed", { clientId, error: cause });
    return error("The conversation log could not be exported.", 503);
  }
}
