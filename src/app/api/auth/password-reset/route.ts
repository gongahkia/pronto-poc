import { NextResponse } from "next/server";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { assertSameOrigin } from "@/lib/http/csrf";
import { checkLoginAttempt, recordLoginFailure, recordLoginSuccess } from "@/lib/login-throttle";
import { resetPasswordWithLink } from "@/lib/password-reset";
import { privatePilotEnabled } from "@/lib/pilot-policy";

/** Sets a new password from a one-time link: {token, email, password}. The user then signs in as usual. */
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  if (!privatePilotEnabled()) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  const ip = clientIpFromHeaders(request.headers);
  try {
    const input = await request.json();
    const email = typeof input.email === "string" ? input.email : "";
    if (!email) throw new Error("Email is required.");
    const decision = await checkLoginAttempt({ email, ip });
    if (!decision.allowed)
      return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } });
    await resetPasswordWithLink(input);
    await recordLoginSuccess({ email });
    return NextResponse.json({ ok: true, next: "/login" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    await recordLoginFailure({ ip }).catch(() => {});
    return NextResponse.json({ error: "This reset link didn't work. Check your email, use a password of 12–128 characters, or ask Pronto for a new link." }, { status: 400 });
  }
}
