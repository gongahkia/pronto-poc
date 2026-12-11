import { publicAppUrl } from "@/lib/http/redirect";
import { assertSameOrigin } from "@/lib/http/csrf";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { NextResponse } from "next/server";
import { login } from "@/lib/auth";
import { safeReturnTo, signedInDestination } from "@/lib/auth-navigation";
import {
  checkLoginAttempt, recordLoginFailure, recordLoginSuccess, sleep, throttledResponseBody,
} from "@/lib/login-throttle";

export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;

  const form = await request.formData();
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const returnTo = safeReturnTo(form.get("next"));
  const ip = clientIpFromHeaders(request.headers);

  try {
    const decision = await checkLoginAttempt({ email, ip });
    if (!decision.allowed) return NextResponse.json(throttledResponseBody(decision), {
      status: 429,
      headers: { "Retry-After": String(decision.retryAfterSeconds), "Cache-Control": "no-store" },
    });
    if (decision.delayMs) await sleep(decision.delayMs);
  } catch { return NextResponse.json({ error: "Sign-in is temporarily unavailable. Please retry shortly." }, { status: 503 }); }

  const result = await login(email, password);

  if (result.status === "failed") {
    await recordLoginFailure({ ip }).catch(() => undefined);
    const destination = publicAppUrl("/login?error=1", request.url);
    if (returnTo) destination.searchParams.set("next", returnTo);
    return NextResponse.redirect(destination, 303);
  }
  await recordLoginSuccess({ email }).catch(() => undefined);

  if (result.status === "mfa_required") {
    const destination = publicAppUrl("/login/mfa", request.url);
    if (returnTo) destination.searchParams.set("next", returnTo);
    return NextResponse.redirect(destination, 303);
  }
  if (result.status === "mfa_enrolment_required") {
    return NextResponse.redirect(publicAppUrl("/account/mfa", request.url), 303);
  }

  return NextResponse.redirect(
    publicAppUrl(signedInDestination(result.user.role, returnTo), request.url),
    303,
  );
}
