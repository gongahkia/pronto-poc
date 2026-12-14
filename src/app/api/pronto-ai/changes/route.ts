import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { logWarn } from "@/lib/logger";
import { selfServeUIEnabled } from "@/lib/self-serve/settings";
import { listProntoAiChanges } from "@/lib/pronto-ai/assistant";

export const dynamic = "force-dynamic";

const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

// What Pronto AI changed for this business, newest first, with any undo still available.
export async function GET() {
  if (!selfServeUIEnabled()) return json({ error: "Pronto AI is not enabled." }, 404);
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "client" || !user.clientId)
    return json({ error: "A business membership is required." }, 403);
  enterTenantContext(user);
  try {
    return json({ changes: await listProntoAiChanges(user) });
  } catch (error) {
    logWarn("pronto_ai.changes_failed", { clientId: user.clientId, error });
    return json({ error: "Pronto AI’s changes couldn’t be loaded. Try again." }, 503);
  }
}
