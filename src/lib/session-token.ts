import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserRole } from "@/lib/types";

// Signing and verification only (no database, no next/headers) so the request proxy can read a session too.
export const SESSION_COOKIE_NAME = "pronto_session";
export const MFA_CHALLENGE_COOKIE_NAME = "pronto_mfa_challenge";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
export const MFA_ENROLMENT_TTL_SECONDS = 15 * 60;
const DEFAULT_OPERATOR_SESSION_HOURS = 12;
const LOCAL_AUTH_SECRET = "local-dev-secret-change-me";

export type SessionUser = {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  clientId: string | null;
};

export type SessionPayload = SessionUser & {
  exp: number;
  sv: number;
  /** True when this session passed a TOTP or recovery-code check. */
  mfa?: boolean;
  /** A restricted session that may only complete operator MFA enrolment. */
  scope?: "mfa_enrol";
};

export type MfaChallengePayload = {
  userId: string;
  sv: number;
  exp: number;
};

/** Operators default to 12 hours (PRONTO_OPERATOR_SESSION_HOURS, 1–168); business staff keep 7 days. */
export function sessionTtlSeconds(role: UserRole): number {
  if (role !== "operator") return SESSION_TTL_SECONDS;
  const configured = Number(process.env.PRONTO_OPERATOR_SESSION_HOURS);
  const hours = Number.isFinite(configured) && configured > 0
    ? Math.min(Math.max(configured, 1), 168) : DEFAULT_OPERATOR_SESSION_HOURS;
  return Math.round(hours * 3600);
}

function authSecret(): string {
  const secret = process.env.AUTH_SECRET ?? LOCAL_AUTH_SECRET;
  if (process.env.NODE_ENV === "production" && secret === LOCAL_AUTH_SECRET) {
    throw new Error("AUTH_SECRET must be set to a non-default value in production.");
  }
  return secret;
}

// Session tokens sign the body alone (unchanged format); other token kinds are domain-separated by a prefix.
function sign(value: string, purpose = ""): string {
  return createHmac("sha256", authSecret()).update(purpose ? `${purpose}.${value}` : value).digest("base64url");
}

function encodeSigned(payload: object, purpose = ""): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, purpose)}`;
}

function decodeSigned<T extends { exp?: unknown }>(cookieValue: string | undefined, purpose = ""): T | null {
  if (!cookieValue) {
    return null;
  }

  const [body, signature, extra] = cookieValue.split(".");
  if (!body || !signature || extra !== undefined) {
    return null;
  }

  const expected = sign(body, purpose);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return null;
  }

  let payload: T;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) {
    return null;
  }

  return payload;
}

export function encodeSession(payload: SessionPayload): string {
  return encodeSigned(payload);
}

export function decodeSession(cookieValue: string | undefined): SessionPayload | null {
  return decodeSigned<SessionPayload>(cookieValue);
}

export function encodeMfaChallenge(payload: MfaChallengePayload): string {
  return encodeSigned(payload, "mfa-challenge");
}

export function decodeMfaChallenge(cookieValue: string | undefined): MfaChallengePayload | null {
  return decodeSigned<MfaChallengePayload>(cookieValue, "mfa-challenge");
}
