import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { enterTenantContext } from "@/lib/tenant-context";
import { addSupportNote } from "@/lib/business-support-notes";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  if (!privatePilotEnabled())
    return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  const actor = await getSessionUser();
  if (!actor)
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (actor.role !== "client" || !actor.clientId)
    return NextResponse.json(
      { error: "Business account required." },
      { status: 403 },
    );
  enterTenantContext(actor);
  try {
    const { conversationId } = await params;
    const input = await request.json();
    await addSupportNote(actor, conversationId, input.body);
    return NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Note could not be saved. Check permission, conversation and the 2,000-character limit.",
      },
      { status: 409 },
    );
  }
}
