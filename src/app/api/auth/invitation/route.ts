import { NextResponse } from "next/server";
import { establishSession } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { acceptWorkspaceInvitation } from "@/lib/workspace-invitations";
import { allowLoginAttempt } from "@/lib/login-throttle";
import { privatePilotEnabled } from "@/lib/pilot-policy";

export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  if (!privatePilotEnabled()) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  try {
    const input = await request.json();
    if (!await allowLoginAttempt(typeof input.email === "string" ? input.email : "invitation"))
      return NextResponse.json({ error: "Too many attempts. Try again in 15 minutes." }, { status: 429 });
    const user = await acceptWorkspaceInvitation(input);
    await establishSession(user);
    return NextResponse.json({ ok: true, next: "/client/setup" }, { headers: { "Cache-Control": "no-store" } });
  } catch { return NextResponse.json({ error: "Invitation is unavailable. Check your invited email, a password of 12–128 characters, and the invitation expiry." }, { status: 400 }); }
}
