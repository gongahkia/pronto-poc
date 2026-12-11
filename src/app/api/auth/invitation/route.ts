import { NextResponse } from "next/server";
import { establishSession } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { acceptWorkspaceInvitation } from "@/lib/workspace-invitations";
import { checkLoginAttempt } from "@/lib/login-throttle";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { privatePilotEnabled } from "@/lib/pilot-policy";

export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  if (!privatePilotEnabled()) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  try {
    const input = await request.json();
    const decision = await checkLoginAttempt({
      email: typeof input.email === "string" ? input.email : "invitation", ip: clientIpFromHeaders(request.headers) });
    if (!decision.allowed)
      return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } });
    const user = await acceptWorkspaceInvitation(input);
    await establishSession(user);
    return NextResponse.json({ ok: true, next: "/client/setup" }, { headers: { "Cache-Control": "no-store" } });
  } catch { return NextResponse.json({ error: "Invitation is unavailable. Check your invited email, a password of 12–128 characters, and the invitation expiry." }, { status: 400 }); }
}
