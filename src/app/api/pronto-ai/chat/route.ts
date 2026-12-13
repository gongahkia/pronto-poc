import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertSameOrigin } from "@/lib/http/csrf";
import { logWarn } from "@/lib/logger";
import { selfServeUIEnabled } from "@/lib/self-serve/settings";
import { prontoAiTurn } from "@/lib/pronto-ai/assistant";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  if (!selfServeUIEnabled()) return json({ error: "Pronto AI is not enabled." }, 404);
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "client" || !user.clientId)
    return json({ error: "A business membership is required." }, 403);
  enterTenantContext(user);
  if (Number(request.headers.get("content-length")) > 64000)
    return json({ error: "That conversation is too long. Start a new chat." }, 413);
  try {
    return json(await prontoAiTurn(user, await request.json()));
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return json({ error: "Messages must be under 2,000 characters. Start a new chat if this one is long." }, 400);
    logWarn("pronto_ai.request_failed", { clientId: user.clientId, error });
    return json({ error: "Pronto AI couldn’t answer just now. Try again." }, 503);
  }
}
