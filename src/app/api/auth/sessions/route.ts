import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { recordAuditLog } from "@/lib/audit";
import { getSessionUser, revokeUserSessions } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { publicAppUrl } from "@/lib/http/redirect";
import { MFA_CHALLENGE_COOKIE_NAME, SESSION_COOKIE_NAME } from "@/lib/session-token";
import { enterTenantContext } from "@/lib/tenant-context";

// "Sign out of all devices": invalidates every session of the signed-in user, including this one.
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(publicAppUrl("/login", request.url), 303);
  enterTenantContext(user);
  await revokeUserSessions(user.userId);
  await recordAuditLog({
    clientId: user.clientId, actorUserId: user.userId, action: "auth.sessions_revoked",
    targetType: "user", targetId: user.userId, metadata: { role: user.role, scope: "all_devices" },
  });
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
  cookieStore.delete(MFA_CHALLENGE_COOKIE_NAME);
  const destination = publicAppUrl("/login", request.url);
  destination.searchParams.set("signedOut", "all");
  return NextResponse.redirect(destination, 303);
}
