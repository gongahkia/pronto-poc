import { createHmac } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { appBaseUrl } from "@/lib/env";
import { operatorForAgentKey } from "@/lib/agent-keys";
import { getMfaState, verifyMfaCode } from "@/lib/mfa";
import { operatorMfaRequired } from "@/lib/mfa-policy";
import { hashPassword, verifyPassword } from "@/lib/password";
import { enterTenantContext } from "@/lib/tenant-context";
import {
  MFA_CHALLENGE_COOKIE_NAME, MFA_CHALLENGE_TTL_SECONDS, MFA_ENROLMENT_TTL_SECONDS, SESSION_COOKIE_NAME,
  decodeMfaChallenge, decodeSession, encodeMfaChallenge, encodeSession, sessionTtlSeconds,
  type MfaChallengePayload, type SessionPayload, type SessionUser,
} from "@/lib/session-token";
import type { User, UserRole } from "@/lib/types";

const COOKIE_NAME = SESSION_COOKIE_NAME;
const LOCAL_AUTH_SECRET = "local-dev-secret-change-me";
// A well-formed scrypt hash that matches no password: unknown accounts still pay for one scrypt run.
const DUMMY_PASSWORD_HASH = `scrypt$pronto-timing-dummy-salt$${Buffer.alloc(64).toString("base64url")}`;
export const SESSION_QUERY =
  "select u.*, exists(select 1 from user_mfa_totp m where m.user_id = u.id and m.confirmed_at is not null) as mfa_enabled from users u where u.id = $1 and u.session_version = $2";

export type { SessionUser };
type SessionRow = User & { mfa_enabled?: boolean };

function toSessionUser(user: Pick<User, "id" | "email" | "name" | "role" | "client_id">): SessionUser {
  return { userId: user.id, email: user.email, name: user.name, role: user.role, clientId: user.client_id };
}

// Operators who enrolled must have passed MFA in this session; when MFA is required, an operator
// without MFA only holds a restricted enrolment session, which never counts as signed in.
function sessionSatisfiesMfa(user: SessionRow, payload: SessionPayload): boolean {
  if (user.role !== "operator") return true;
  if (user.mfa_enabled) return payload.mfa === true;
  return !operatorMfaRequired();
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const headerStore = await headers();
  const authorization = headerStore.get("authorization") ?? "";
  if (/^bearer\s+pbt_/i.test(authorization)) {
    // Set by the proxy only on admin API routes; anywhere else an agent key signs nobody in.
    if (headerStore.get("x-pronto-agent-admin") !== "1") return null;
    return agentSessionUser(authorization.replace(/^bearer\s+/i, "").trim());
  }
  const cookieStore = await cookies();
  return getSessionUserFromToken(cookieStore.get(COOKIE_NAME)?.value);
}

/**
 * An operator agent key acts as its operator (role operator, no business).
 * MFA-confirmed actions still ask for a code the agent doesn't have.
 */
export async function agentSessionUser(token: string): Promise<SessionUser | null> {
  const operator = await operatorForAgentKey(token);
  if (!operator) return null;
  return { userId: operator.userId, email: operator.email, name: operator.name, role: "operator", clientId: null };
}

// revalidate a request's captured cookie during streaming without relying on Next request-local APIs.
export async function getSessionUserFromToken(cookieValue: string | undefined): Promise<SessionUser | null> {
  const payload = decodeSession(cookieValue);
  if (!payload || payload.scope) {
    return null;
  }

  const result = await query<SessionRow>(SESSION_QUERY, [payload.userId, payload.sv]);
  const currentUser = result.rows[0];
  if (!currentUser || !sessionSatisfiesMfa(currentUser, payload)) {
    return null;
  }

  return toSessionUser(currentUser);
}

/** The signed-in operator, or an operator holding the restricted enrolment-only session. */
export async function getMfaEnrolmentUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const payload = decodeSession(cookieStore.get(COOKIE_NAME)?.value);
  if (!payload) return null;
  const user = (await query<SessionRow>(SESSION_QUERY, [payload.userId, payload.sv])).rows[0];
  if (!user || user.role !== "operator") return null;
  if (payload.scope === "mfa_enrol" || sessionSatisfiesMfa(user, payload)) return toSessionUser(user);
  return null;
}

/** The current session cookie's payload, if it is validly signed and unexpired (no database check). */
export async function currentSessionPayload(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  return decodeSession(cookieStore.get(COOKIE_NAME)?.value);
}

export async function requireUser(role?: UserRole): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) {
    if (await getMfaEnrolmentUser()) redirect("/account/mfa");
    redirect(role === "client" ? "/login?next=/client/inbox" : "/login");
  }
  if (role && user.role !== role) redirect(role === "client"
    ? "/access?reason=business-role" : "/access?reason=operator-role");
  enterTenantContext(user);
  return user;
}

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production" && appBaseUrl().startsWith("https://"),
    maxAge,
    path: "/",
  };
}

export async function establishSession(
  user: Pick<User, "id" | "email" | "name" | "role" | "client_id" | "session_version">,
  options: { mfa?: boolean; scope?: "mfa_enrol" } = {},
): Promise<SessionUser> {
  const sessionUser = toSessionUser(user);
  const ttl = options.scope ? MFA_ENROLMENT_TTL_SECONDS : sessionTtlSeconds(user.role);
  const cookieStore = await cookies();
  cookieStore.set(
    COOKIE_NAME,
    encodeSession({
      ...sessionUser,
      exp: Math.floor(Date.now() / 1000) + ttl,
      sv: user.session_version,
      ...(options.mfa ? { mfa: true } : {}),
      ...(options.scope ? { scope: options.scope } : {}),
    }),
    cookieOptions(ttl),
  );
  return sessionUser;
}

/** Keyed hash of an attempted email for audit rows; the raw address is never stored. */
export function auditEmailHash(email: string): string {
  const secret = process.env.AUTH_SECRET ?? LOCAL_AUTH_SECRET;
  return createHmac("sha256", secret).update(`audit-email:${email.trim().toLowerCase()}`).digest("hex").slice(0, 32);
}

/** Always runs exactly one scrypt derivation so unknown and passwordless accounts take as long as real ones. */
export async function verifyPasswordUniform(password: string, encodedHash: string | null | undefined): Promise<boolean> {
  if (encodedHash?.startsWith("scrypt$")) return verifyPassword(password, encodedHash);
  await verifyPassword(password, DUMMY_PASSWORD_HASH);
  return false;
}

export type LoginResult =
  | { status: "failed" }
  | { status: "signed_in"; user: SessionUser }
  | { status: "mfa_required" }
  | { status: "mfa_enrolment_required"; user: SessionUser };

export async function login(email: string, password: string): Promise<LoginResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const result = await query<User>("select * from users where email = $1", [
    normalizedEmail,
  ]);
  const user = result.rows[0];
  const valid = await verifyPasswordUniform(password, user?.password_hash);
  if (!user || !valid) {
    await recordAuditLog({
      clientId: user?.client_id ?? null,
      actorUserId: user?.id ?? null,
      action: "auth.login_failed",
      targetType: "user",
      ...(user ? { targetId: user.id } : {}),
      metadata: { emailHash: auditEmailHash(normalizedEmail), reason: user ? "invalid_password" : "user_not_found" },
    });
    return { status: "failed" };
  }

  if (user.role === "operator") {
    const mfa = await getMfaState(user.id);
    if (mfa.enabled) {
      await setMfaChallenge({ userId: user.id, sv: user.session_version });
      await recordAuditLog({
        clientId: null, actorUserId: user.id, action: "auth.login_mfa_challenged",
        targetType: "user", targetId: user.id, metadata: { role: user.role },
      });
      return { status: "mfa_required" };
    }
    if (operatorMfaRequired()) {
      const sessionUser = await establishSession(user, { scope: "mfa_enrol" });
      await recordAuditLog({
        clientId: null, actorUserId: user.id, action: "auth.login_mfa_enrolment_only",
        targetType: "user", targetId: user.id, metadata: { role: user.role },
      });
      return { status: "mfa_enrolment_required", user: sessionUser };
    }
  }

  const sessionUser = await establishSession(user);

  await recordAuditLog({
    clientId: user.client_id,
    actorUserId: user.id,
    action: "auth.login_succeeded",
    targetType: "user",
    targetId: user.id,
    metadata: { email: user.email, role: user.role },
  });

  return { status: "signed_in", user: sessionUser };
}

async function setMfaChallenge(input: { userId: string; sv: number }): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(
    MFA_CHALLENGE_COOKIE_NAME,
    encodeMfaChallenge({ ...input, exp: Math.floor(Date.now() / 1000) + MFA_CHALLENGE_TTL_SECONDS }),
    cookieOptions(MFA_CHALLENGE_TTL_SECONDS),
  );
}

export async function readMfaChallenge(): Promise<MfaChallengePayload | null> {
  const cookieStore = await cookies();
  return decodeMfaChallenge(cookieStore.get(MFA_CHALLENGE_COOKIE_NAME)?.value);
}

export type MfaChallengeResult =
  | { status: "expired" }
  | { status: "failed" }
  | { status: "signed_in"; user: SessionUser; method: "totp" | "recovery_code"; recoveryCodesRemaining?: number };

/** Second sign-in step: a TOTP code or one unused recovery code against the pending challenge cookie. */
export async function completeMfaChallenge(code: string): Promise<MfaChallengeResult> {
  const challenge = await readMfaChallenge();
  if (!challenge) return { status: "expired" };
  const user = (await query<User>("select * from users where id = $1 and session_version = $2",
    [challenge.userId, challenge.sv])).rows[0];
  if (!user || user.role !== "operator") return { status: "expired" };
  const verified = await verifyMfaCode(user.id, code, { allowRecoveryCode: true });
  if (!verified.ok) {
    await recordAuditLog({
      clientId: null, actorUserId: user.id, action: "auth.mfa_failed",
      targetType: "user", targetId: user.id, metadata: { stage: "login" },
    });
    return { status: "failed" };
  }
  const cookieStore = await cookies();
  cookieStore.delete(MFA_CHALLENGE_COOKIE_NAME);
  const sessionUser = await establishSession(user, { mfa: true });
  await recordAuditLog({
    clientId: null, actorUserId: user.id, action: "auth.login_succeeded",
    targetType: "user", targetId: user.id,
    metadata: { email: user.email, role: user.role, mfa: verified.method },
  });
  return {
    status: "signed_in", user: sessionUser, method: verified.method,
    ...(verified.method === "recovery_code" ? { recoveryCodesRemaining: verified.remaining } : {}),
  };
}

/** Increments session_version, which invalidates every outstanding session token for the user. */
export async function revokeUserSessions(userId: string): Promise<number | null> {
  const result = await query<{ session_version: number }>(
    "update users set session_version = session_version + 1 where id = $1 returning session_version",
    [userId],
  );
  return result.rows[0]?.session_version ?? null;
}

/** Ends the current session server-side: the old token stops working even if it was copied. */
export async function logout(): Promise<void> {
  const cookieStore = await cookies();
  const payload = decodeSession(cookieStore.get(COOKIE_NAME)?.value);
  if (payload) {
    await query(
      "update users set session_version = session_version + 1 where id = $1 and session_version = $2",
      [payload.userId, payload.sv],
    );
  }
  cookieStore.delete(COOKIE_NAME);
  cookieStore.delete(MFA_CHALLENGE_COOKIE_NAME);
}

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordChangeResult = { ok: true } | { ok: false; reason: "invalid_current" | "invalid_new" };

/** Changes the password, signs out every other session and re-issues this device's session. */
export async function changePassword(
  actor: SessionUser, currentPassword: string, newPassword: string,
): Promise<PasswordChangeResult> {
  if (newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > PASSWORD_MAX_LENGTH || newPassword === currentPassword)
    return { ok: false, reason: "invalid_new" };
  const user = (await query<User>("select * from users where id = $1", [actor.userId])).rows[0];
  if (!await verifyPasswordUniform(currentPassword, user?.password_hash) || !user) {
    await recordAuditLog({
      clientId: actor.clientId, actorUserId: actor.userId, action: "auth.password_change_failed",
      targetType: "user", targetId: actor.userId, metadata: { reason: "invalid_current" },
    });
    return { ok: false, reason: "invalid_current" };
  }
  const passwordHash = await hashPassword(newPassword);
  const updated = await query<User>(
    "update users set password_hash = $2, session_version = session_version + 1 where id = $1 returning *",
    [actor.userId, passwordHash],
  );
  // A reset link given out earlier must not undo this change.
  if (actor.clientId) await query(
    "update password_reset_links set revoked_at = now() where client_id = $1 and user_id = $2 and used_at is null and revoked_at is null",
    [actor.clientId, actor.userId],
  );
  const current = await currentSessionPayload();
  await establishSession(updated.rows[0], { mfa: current?.mfa === true });
  await recordAuditLog({
    clientId: actor.clientId, actorUserId: actor.userId, action: "auth.password_changed",
    targetType: "user", targetId: actor.userId, metadata: { otherSessionsRevoked: true },
  });
  return { ok: true };
}
