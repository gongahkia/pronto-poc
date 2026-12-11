import { NextResponse } from "next/server";
import { changePassword, getSessionUser } from "@/lib/auth";
import { safeReturnTo } from "@/lib/auth-navigation";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { assertSameOrigin } from "@/lib/http/csrf";
import { checkLoginAttempt, recordLoginFailure, recordLoginSuccess } from "@/lib/login-throttle";
import { publicAppUrl } from "@/lib/http/redirect";
import { enterTenantContext } from "@/lib/tenant-context";

// Password change for the signed-in user; all other sessions are revoked by the session_version bump.
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(publicAppUrl("/login", request.url), 303);
  enterTenantContext(user);
  const form = await request.formData();
  const fallback = user.role === "operator" ? "/admin/security" : "/client/settings";
  const destination = publicAppUrl(safeReturnTo(form.get("next")) ?? fallback, request.url);
  // A stolen session must not become an unthrottled password oracle.
  const ip = clientIpFromHeaders(request.headers);
  const decision = await checkLoginAttempt({ email: user.email, ip });
  if (!decision.allowed) {
    destination.searchParams.set("password", "throttled");
    return NextResponse.redirect(destination, 303);
  }
  const result = await changePassword(
    user, String(form.get("currentPassword") ?? ""), String(form.get("newPassword") ?? ""),
  );
  if (result.ok) await recordLoginSuccess({ email: user.email });
  else if (result.reason === "invalid_current") await recordLoginFailure({ ip });
  destination.searchParams.set("password", result.ok ? "changed" : result.reason === "invalid_current" ? "wrong" : "invalid");
  return NextResponse.redirect(destination, 303);
}
