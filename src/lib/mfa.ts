import { recordAuditLog } from "@/lib/audit";
import { query, transaction, type Queryable } from "@/lib/db";
import { openSecret, sealSecret, sealedSecretNeedsReseal } from "@/lib/secret-envelope";
import { checkMfaAttempt, recordMfaSuccess } from "@/lib/login-throttle";
import { operatorMfaRequired } from "@/lib/mfa-policy";
import type { SessionUser } from "@/lib/session-token";
import {
  formatManualKey, generateRecoveryCodes, generateTotpSecret, hashRecoveryCode, looksLikeRecoveryCode,
  otpauthUri, verifyTotp,
} from "@/lib/totp";

// Operator TOTP MFA. The TOTP secret is sealed with the versioned secret envelope (PRONTO_SECRETS_KEY,
// AES-256-GCM, bound to the user id so it rotates with other secrets); recovery codes are stored only as
// salted hashes.

export class MfaError extends Error {
  constructor(message: string, readonly code: "required" | "invalid" | "enrolment_required" | "unavailable" = "invalid") {
    super(message);
    this.name = "MfaError";
  }
}

export { operatorMfaRequired };

/** AES-GCM additional data: an authenticator secret only opens for its own user. */
export function mfaSecretBinding(userId: string): string {
  return `mfa:${userId}`;
}

export function sealMfaSecret(secret: string, userId: string): string {
  return `v2:${JSON.stringify(sealSecret(secret, mfaSecretBinding(userId)))}`;
}

export function openMfaSecret(value: string, userId: string): string {
  if (!value.startsWith("v2:")) throw new MfaError("Stored authenticator is unreadable.", "unavailable");
  const sealed = JSON.parse(value.slice(3)) as { ciphertext: string; nonce: string; tag: string };
  return openSecret(sealed, mfaSecretBinding(userId)).toString("utf8");
}

/** True when a stored authenticator secret is not sealed by the current key (see secret re-encryption). */
export function mfaSecretNeedsReseal(value: string): boolean {
  if (!value.startsWith("v2:")) return true;
  return sealedSecretNeedsReseal(JSON.parse(value.slice(3)) as { ciphertext: string }, true);
}

type TotpRow = {
  secret_encrypted: string | null;
  confirmed_at: Date | null;
  pending_secret_encrypted: string | null;
  last_used_step: string | number | null;
};

export type MfaState = { enabled: boolean; pending: boolean; recoveryCodesRemaining: number };

export async function getMfaState(userId: string, db: Queryable = { query }): Promise<MfaState> {
  const result = await db.query<{ enabled: boolean; pending: boolean; remaining: number }>(
    `select coalesce(m.confirmed_at is not null, false) enabled, coalesce(m.pending_secret_encrypted is not null, false) pending,
       (select count(*)::int from user_mfa_recovery_codes r where r.user_id=$1 and r.used_at is null) remaining
     from (select $1::uuid id) u left join user_mfa_totp m on m.user_id=u.id`,
    [userId],
  );
  const row = result.rows[0];
  return { enabled: row?.enabled === true, pending: row?.pending === true, recoveryCodesRemaining: row?.remaining ?? 0 };
}

async function consumeTotp(db: Queryable, userId: string, row: TotpRow, code: string, encrypted: string, nowMs: number): Promise<number | null> {
  const lastUsedStep = row.last_used_step === null ? null : Number(row.last_used_step);
  const step = verifyTotp(openMfaSecret(encrypted, userId), code, { nowMs, lastUsedStep });
  if (step === null) return null;
  // Atomic replay protection: a step can be consumed once, even by concurrent requests.
  const claimed = await db.query(
    "update user_mfa_totp set last_used_step=$2, updated_at=now() where user_id=$1 and (last_used_step is null or last_used_step < $2) returning user_id",
    [userId, step],
  );
  return claimed.rowCount ? step : null;
}

export type MfaVerification =
  | { ok: true; method: "totp" }
  | { ok: true; method: "recovery_code"; remaining: number }
  | { ok: false };

/** Verifies a current TOTP code (or, when allowed, an unused recovery code, which is then spent). */
export async function verifyMfaCode(
  userId: string, rawCode: string, options: { allowRecoveryCode?: boolean; nowMs?: number } = {},
): Promise<MfaVerification> {
  const code = String(rawCode ?? "").trim().slice(0, 64);
  if (!code) return { ok: false };
  const row = (await query<TotpRow>("select * from user_mfa_totp where user_id=$1", [userId])).rows[0];
  if (!row?.confirmed_at || !row.secret_encrypted) return { ok: false };
  if (/^\d{3}\s?\d{3}$/.test(code)) {
    const step = await consumeTotp({ query }, userId, row, code, row.secret_encrypted, options.nowMs ?? Date.now());
    return step === null ? { ok: false } : { ok: true, method: "totp" };
  }
  if (!options.allowRecoveryCode || !looksLikeRecoveryCode(code)) return { ok: false };
  const used = await query(
    "update user_mfa_recovery_codes set used_at=now() where user_id=$1 and code_hash=$2 and used_at is null returning id",
    [userId, hashRecoveryCode(userId, code)],
  );
  if (!used.rowCount) return { ok: false };
  const remaining = (await getMfaState(userId)).recoveryCodesRemaining;
  await recordAuditLog({
    clientId: null, actorUserId: userId, action: "auth.mfa_recovery_code_used",
    targetType: "user", targetId: userId, metadata: { remaining },
  });
  return { ok: true, method: "recovery_code", remaining };
}

// Code checks outside the sign-in route share the per-user MFA delay bucket, so a stolen session
// cannot guess step-up codes at full speed.
async function guardCodeAttempt(userId: string): Promise<void> {
  const decision = await checkMfaAttempt({ userId, ip: null });
  if (!decision.allowed)
    throw new MfaError(`Too many code attempts. Wait ${decision.retryAfterSeconds} seconds and try again.`, "invalid");
}

export type EnrolmentStart = { secret: string; manualKey: string; otpauthUri: string };

/**
 * Generates a new pending secret server-side. Replacing an active authenticator requires a current
 * code (TOTP or recovery code); the old authenticator keeps working until the new one is confirmed.
 */
export async function beginMfaEnrolment(user: Pick<SessionUser, "userId" | "email" | "role">, currentCode?: string): Promise<EnrolmentStart> {
  if (user.role !== "operator") throw new MfaError("Authenticator sign-in is available for Pronto operators only.", "unavailable");
  const state = await getMfaState(user.userId);
  if (state.enabled) {
    await guardCodeAttempt(user.userId);
    const verified = await verifyMfaCode(user.userId, currentCode ?? "", { allowRecoveryCode: true });
    if (!verified.ok) throw new MfaError("Enter a current authenticator or recovery code to replace your authenticator.", "required");
    await recordMfaSuccess({ userId: user.userId });
  }
  const secret = generateTotpSecret();
  await query(
    `insert into user_mfa_totp(user_id,pending_secret_encrypted,pending_created_at) values($1,$2,now())
     on conflict(user_id) do update set pending_secret_encrypted=excluded.pending_secret_encrypted,
       pending_created_at=now(), updated_at=now()`,
    [user.userId, sealMfaSecret(secret, user.userId)],
  );
  await recordAuditLog({
    clientId: null, actorUserId: user.userId, action: "auth.mfa_enrolment_started",
    targetType: "user", targetId: user.userId, metadata: { replacing: state.enabled },
  });
  return {
    secret, manualKey: formatManualKey(secret),
    otpauthUri: otpauthUri({ secret, account: user.email, issuer: mfaIssuer() }),
  };
}

function mfaIssuer(): string {
  const environment = process.env.PRONTO_ENVIRONMENT;
  return environment && environment !== "production" ? `Pronto ${environment}` : "Pronto";
}

/** Confirms the pending secret with a code from the app; returns fresh one-time recovery codes (shown once). */
export async function confirmMfaEnrolment(user: Pick<SessionUser, "userId" | "role">, code: string, nowMs = Date.now()): Promise<{ recoveryCodes: string[] }> {
  if (user.role !== "operator") throw new MfaError("Authenticator sign-in is available for Pronto operators only.", "unavailable");
  await guardCodeAttempt(user.userId);
  const result = await transaction(async (db) => {
    const row = (await db.query<TotpRow & { pending_created_at: Date | null }>(
      "select * from user_mfa_totp where user_id=$1 for update", [user.userId])).rows[0];
    if (!row?.pending_secret_encrypted || !row.pending_created_at ||
        nowMs - new Date(row.pending_created_at).getTime() > 30 * 60 * 1000)
      throw new MfaError("Start authenticator setup again; the setup key has expired.", "invalid");
    const pending = openMfaSecret(row.pending_secret_encrypted, user.userId);
    const step = verifyTotp(pending, code, { nowMs });
    if (step === null) throw new MfaError("That code did not match. Check the device clock and enter the current code.", "invalid");
    await db.query(
      `update user_mfa_totp set secret_encrypted=pending_secret_encrypted, confirmed_at=now(), last_used_step=$2,
         pending_secret_encrypted=null, pending_created_at=null, updated_at=now() where user_id=$1`,
      [user.userId, step],
    );
    const recoveryCodes = await replaceRecoveryCodes(db, user.userId);
    await recordAuditLog({
      clientId: null, actorUserId: user.userId, action: "auth.mfa_enrolled",
      targetType: "user", targetId: user.userId, metadata: { recoveryCodes: recoveryCodes.length },
    }, db);
    return { recoveryCodes };
  });
  await recordMfaSuccess({ userId: user.userId });
  return result;
}

async function replaceRecoveryCodes(db: Queryable, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await db.query("delete from user_mfa_recovery_codes where user_id=$1", [userId]);
  await db.query(
    "insert into user_mfa_recovery_codes(user_id,code_hash) select $1, unnest($2::text[])",
    [userId, codes.map((code) => hashRecoveryCode(userId, code))],
  );
  return codes;
}

/** Replaces all recovery codes after a fresh TOTP check. */
export async function regenerateRecoveryCodes(user: Pick<SessionUser, "userId" | "role">, code: string): Promise<{ recoveryCodes: string[] }> {
  await requireRecentOperatorMfa(user, code);
  return transaction(async (db) => {
    const recoveryCodes = await replaceRecoveryCodes(db, user.userId);
    await recordAuditLog({
      clientId: null, actorUserId: user.userId, action: "auth.mfa_recovery_codes_regenerated",
      targetType: "user", targetId: user.userId, metadata: { recoveryCodes: recoveryCodes.length },
    }, db);
    return { recoveryCodes };
  });
}

/**
 * Step-up check for sensitive operator actions (create_operator, revoke sessions, customer erasure, …).
 * Requires a fresh TOTP code (recovery codes are not accepted; each code works once).
 * When MFA is not required on this deployment and the operator has not enrolled, the check passes so
 * local development keeps working; once enrolled, a code is always required.
 */
export async function requireRecentOperatorMfa(user: Pick<SessionUser, "userId" | "role">, code: unknown): Promise<void> {
  if (user.role !== "operator") throw new MfaError("Operator access is required.", "unavailable");
  const state = await getMfaState(user.userId);
  if (!state.enabled) {
    if (operatorMfaRequired()) throw new MfaError("Set up authenticator sign-in before this action.", "enrolment_required");
    return;
  }
  if (typeof code !== "string" || !/^\d{3}\s?\d{3}$/.test(code.trim()))
    throw new MfaError("Enter the current 6-digit authenticator code to confirm this action.", "required");
  await guardCodeAttempt(user.userId);
  const verified = await verifyMfaCode(user.userId, code.trim());
  if (!verified.ok)
    throw new MfaError("That authenticator code is invalid or was already used. Wait for the next code and retry.", "invalid");
  await recordMfaSuccess({ userId: user.userId });
}

/** Break-glass reset used by the founder recovery script: removes MFA and signs the user out everywhere. */
export async function resetUserMfa(input: { userId: string; actorUserId: string | null; reason: string }): Promise<void> {
  await transaction(async (db) => {
    await db.query("delete from user_mfa_recovery_codes where user_id=$1", [input.userId]);
    await db.query("delete from user_mfa_totp where user_id=$1", [input.userId]);
    await db.query("update users set session_version=session_version+1 where id=$1", [input.userId]);
    await recordAuditLog({
      clientId: null, actorUserId: input.actorUserId, action: "auth.mfa_reset",
      targetType: "user", targetId: input.userId, metadata: { reason: input.reason },
    }, db);
  });
}
