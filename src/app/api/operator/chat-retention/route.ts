import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { ChatRetentionError, getChatRetention, setChatRetention } from "@/lib/chat-retention";
import { assertSameOrigin } from "@/lib/http/csrf";
import { logWarn } from "@/lib/logger";

const headers = { "Cache-Control": "private, no-store" };
const change = z.object({ clientId: z.uuid(), days: z.number().nullable(), locked: z.boolean().optional() }).strict();

export async function GET(request: Request) {
  await requireUser("operator");
  const clientId = z.uuid().safeParse(new URL(request.url).searchParams.get("clientId"));
  if (!clientId.success) return NextResponse.json({ error: "Choose a business." }, { status: 400, headers });
  return NextResponse.json(await getChatRetention(clientId.data), { headers });
}

export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  const actor = await requireUser("operator");
  const parsed = change.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Check the business and number of days." }, { status: 400, headers });
  const { clientId, ...value } = parsed.data;
  try { return NextResponse.json(await setChatRetention(actor, clientId, value), { headers }); }
  catch (error) {
    if (error instanceof ChatRetentionError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    logWarn("chat_retention.change_failed", { clientId, error });
    return NextResponse.json({ error: "This change could not be saved. Try again." }, { status: 503, headers });
  }
}
