import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { refuseAgentKey } from "@/lib/http/agent-key";
import { assertSameOrigin } from "@/lib/http/csrf";
import { inviteWorkspaceOwner, revokeWorkspaceInvitation } from "@/lib/workspace-invitations";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { appBaseUrl } from "@/lib/env";

export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  const refused = refuseAgentKey(request); if (refused) return refused;
  const actor = await requireUser("operator");
  if (!privatePilotEnabled()) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  try {
    const input = await request.json();
    if (input.action === "revoke") {
      await revokeWorkspaceInvitation(actor, input.clientId, input.id);
      return NextResponse.json({ ok: true });
    }
    const invitation = await inviteWorkspaceOwner(actor, input);
    return NextResponse.json({ id: invitation.id, expiresAt: invitation.expiresAt,
      url: `${appBaseUrl()}/invite#token=${invitation.token}` }, { headers: { "Cache-Control": "no-store" } });
  } catch { return NextResponse.json({ error: "Invitation could not be saved. Check business, email and existing account." }, { status: 400 }); }
}
