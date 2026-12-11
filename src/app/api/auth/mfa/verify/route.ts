import { NextResponse } from "next/server";
import { completeMfaChallenge, readMfaChallenge } from "@/lib/auth";
import { safeReturnTo, signedInDestination } from "@/lib/auth-navigation";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { assertSameOrigin } from "@/lib/http/csrf";
import { publicAppUrl } from "@/lib/http/redirect";
import {
  checkMfaAttempt, recordLoginFailure, recordMfaSuccess, sleep, throttledResponseBody,
} from "@/lib/login-throttle";

// Second sign-in step for operators with an authenticator: TOTP code or one unused recovery code.
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const form = await request.formData();
  const code = String(form.get("code") ?? "");
  const returnTo = safeReturnTo(form.get("next"));
  const ip = clientIpFromHeaders(request.headers);
  const back = (error: string) => {
    const destination = publicAppUrl(error === "expired" ? "/login?error=expired" : "/login/mfa?error=1", request.url);
    if (returnTo) destination.searchParams.set("next", returnTo);
    return NextResponse.redirect(destination, 303);
  };

  const challenge = await readMfaChallenge();
  if (!challenge) return back("expired");
  try {
    const decision = await checkMfaAttempt({ userId: challenge.userId, ip });
    if (!decision.allowed) return NextResponse.json(throttledResponseBody(decision), {
      status: 429,
      headers: { "Retry-After": String(decision.retryAfterSeconds), "Cache-Control": "no-store" },
    });
    if (decision.delayMs) await sleep(decision.delayMs);
  } catch { return NextResponse.json({ error: "Sign-in is temporarily unavailable. Please retry shortly." }, { status: 503 }); }

  const result = await completeMfaChallenge(code);
  if (result.status !== "signed_in") {
    if (result.status === "failed") await recordLoginFailure({ ip }).catch(() => undefined);
    return back(result.status);
  }
  await recordMfaSuccess({ userId: result.user.userId }).catch(() => undefined);
  let destination = signedInDestination(result.user.role, returnTo);
  // After a recovery code, go straight to the security page to replace the lost authenticator.
  if (result.method === "recovery_code")
    destination = destination.startsWith("/admin") ? "/admin/security?recovery=1" : "/account/mfa";
  return NextResponse.redirect(publicAppUrl(destination, request.url), 303);
}
