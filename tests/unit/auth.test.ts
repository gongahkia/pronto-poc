import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  headers: vi.fn(),
  query: vi.fn(),
  verifyPassword: vi.fn(),
  hashPassword: vi.fn(),
  recordAuditLog: vi.fn(),
  getMfaState: vi.fn(),
  verifyMfaCode: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
  headers: mocks.headers,
}));

vi.mock("@/lib/db", () => ({
  query: mocks.query,
}));

vi.mock("@/lib/password", () => ({
  verifyPassword: mocks.verifyPassword,
  hashPassword: mocks.hashPassword,
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: mocks.recordAuditLog,
}));

vi.mock("@/lib/mfa", () => ({
  getMfaState: mocks.getMfaState,
  verifyMfaCode: mocks.verifyMfaCode,
}));

import {
  SESSION_QUERY, auditEmailHash, completeMfaChallenge, getSessionUser, getSessionUserFromToken, login, logout,
} from "@/lib/auth";
import { decodeMfaChallenge, decodeSession, encodeMfaChallenge, encodeSession } from "@/lib/session-token";

type Jar = Map<string, { value: string; options?: { maxAge?: number } }>;
let jar: Jar;

describe("auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jar = new Map();
    mocks.cookies.mockResolvedValue({
      set: vi.fn((name: string, value: string, options?: { maxAge?: number }) => jar.set(name, { value, options })),
      delete: vi.fn((name: string) => jar.delete(name)),
      get: vi.fn((name: string) => jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    });
    mocks.getMfaState.mockResolvedValue({ enabled: false, pending: false, recoveryCodesRemaining: 0 });
    mocks.headers.mockResolvedValue(new Headers());
  });

  it("signs in an admin agent key only on routes the proxy marked, and never falls back to the cookie", async () => {
    jar.set("pronto_session", { value: "a-real-looking-cookie" });
    const key = "pbt_" + "k".repeat(32);
    const row = { id: "u1", name: "Gabe", email: "gabe@fixture.invalid", admin: true };
    mocks.headers.mockResolvedValue(new Headers({ authorization: `Bearer ${key}` }));
    expect(await getSessionUser()).toBeNull(); // unmarked route: nobody, not the cookie
    expect(mocks.query).not.toHaveBeenCalled();

    mocks.headers.mockResolvedValue(new Headers({ authorization: `Bearer ${key}`, "x-pronto-agent-admin": "1" }));
    mocks.query.mockResolvedValueOnce({ rows: [row] });
    expect(await getSessionUser()).toEqual({ userId: "u1", name: "Gabe", email: "gabe@fixture.invalid", role: "operator", clientId: null });
    mocks.query.mockResolvedValueOnce({ rows: [{ ...row, admin: false }] });
    expect(await getSessionUser()).toBeNull(); // board-only key
    mocks.query.mockResolvedValueOnce({ rows: [] });
    expect(await getSessionUser()).toBeNull(); // revoked or unknown key
    expect(mocks.query.mock.calls.every(([sql]) => String(sql).includes("board_tokens"))).toBe(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails closed when production uses the local default auth secret", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "local-dev-secret-change-me");
    mocks.query.mockResolvedValueOnce({ rows: [userRecord()] });
    mocks.verifyPassword.mockResolvedValueOnce(true);

    await expect(login("owner@example.com", "password")).rejects.toThrow(
      "AUTH_SECRET must be set",
    );
    expect(mocks.recordAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.login_succeeded" }),
    );
  });

  it("revalidates a captured session outside the Next request scope and derives identity from the current database row",async () => {
    mocks.cookies.mockRejectedValue(new Error('Outside request scope'));
    const token=encodeSession({userId:'user-1',email:'cached@example.test',name:'Cached name',role:'operator',clientId:null,sv:7,exp:Math.floor(Date.now()/1000)+60});
    mocks.query.mockResolvedValueOnce({rows:[userRecord()]}).mockResolvedValueOnce({rows:[]});
    expect(await getSessionUserFromToken(token)).toEqual({userId:'user-1',email:'owner@example.com',name:'Owner',role:'client',clientId:'client-1'});
    expect(mocks.query.mock.calls[0]).toEqual([SESSION_QUERY,['user-1',7]]);
    expect(SESSION_QUERY).toContain("u.session_version = $2");
    expect(await getSessionUserFromToken(token)).toBeNull();expect(mocks.query).toHaveBeenCalledTimes(2);expect(mocks.cookies).not.toHaveBeenCalled();
  });
  it("rejects absent, expired and tampered captured cookies before querying the database",async () => {
    const expired=encodeSession({userId:'user-1',email:'owner@example.com',name:'Owner',role:'client',clientId:'client-1',sv:1,exp:1});
    expect(await getSessionUserFromToken(undefined)).toBeNull();expect(await getSessionUserFromToken(expired)).toBeNull();expect(await getSessionUserFromToken(expired+'invalid')).toBeNull();expect(mocks.query).not.toHaveBeenCalled();
  });

  it("never treats an enrolment-only or MFA challenge token as a signed-in session", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const enrol = encodeSession({ userId: "op-1", email: "op@example.test", name: "Op", role: "operator", clientId: null, sv: 1, exp, scope: "mfa_enrol" });
    const challenge = encodeMfaChallenge({ userId: "op-1", sv: 1, exp });
    expect(await getSessionUserFromToken(enrol)).toBeNull();
    expect(await getSessionUserFromToken(challenge)).toBeNull();
    expect(decodeMfaChallenge(encodeSession({ userId: "op-1", email: "", name: "", role: "operator", clientId: null, sv: 1, exp }))).toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("requires the MFA flag for enrolled operators and blocks unenrolled operators when MFA is required", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const base = { userId: "op-1", email: "op@example.test", name: "Op", role: "operator" as const, clientId: null, sv: 1, exp };
    const operator = { ...userRecord(), id: "op-1", role: "operator", client_id: null };
    mocks.query.mockResolvedValue({ rows: [{ ...operator, mfa_enabled: true }] });
    expect(await getSessionUserFromToken(encodeSession(base))).toBeNull();
    expect(await getSessionUserFromToken(encodeSession({ ...base, mfa: true }))).toMatchObject({ userId: "op-1" });
    mocks.query.mockResolvedValue({ rows: [{ ...operator, mfa_enabled: false }] });
    vi.stubEnv("PRONTO_OPERATOR_MFA_REQUIRED", "1");
    expect(await getSessionUserFromToken(encodeSession(base))).toBeNull();
    vi.stubEnv("PRONTO_OPERATOR_MFA_REQUIRED", "0");
    expect(await getSessionUserFromToken(encodeSession(base))).toMatchObject({ userId: "op-1" });
  });

  it("audits unknown-user failures with a keyed email hash, never the raw address", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });

    const result = await login("Missing@Example.com ", "password");

    expect(result).toEqual({ status: "failed" });
    expect(mocks.recordAuditLog).toHaveBeenCalledWith({
      clientId: null,
      actorUserId: null,
      action: "auth.login_failed",
      targetType: "user",
      metadata: {
        emailHash: auditEmailHash("missing@example.com"),
        reason: "user_not_found",
      },
    });
    expect(JSON.stringify(mocks.recordAuditLog.mock.calls)).not.toContain("missing@example.com");
    expect(auditEmailHash("missing@example.com")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("runs one password derivation on every path so response time does not reveal account existence", async () => {
    mocks.verifyPassword.mockResolvedValue(false);
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await login("missing@example.com", "password");
    mocks.query.mockResolvedValueOnce({ rows: [{ ...userRecord(), password_hash: "!" }] });
    await login("guest@example.com", "password");
    mocks.query.mockResolvedValueOnce({ rows: [userRecord()] });
    await login("owner@example.com", "password");
    expect(mocks.verifyPassword).toHaveBeenCalledTimes(3);
    const [missing, guest, real] = mocks.verifyPassword.mock.calls.map((call) => call[1] as string);
    expect(missing).toMatch(/^scrypt\$[^$]+\$[A-Za-z0-9_-]{86}$/);
    expect(guest).toBe(missing);
    expect(real).toBe("scrypt$salt$key");
  });

  it("gives business staff a 7-day session and operators the configured shorter session", async () => {
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.query.mockResolvedValueOnce({ rows: [userRecord()] });
    expect(await login("owner@example.com", "pw")).toMatchObject({ status: "signed_in" });
    expect(jar.get("pronto_session")?.options?.maxAge).toBe(7 * 86400);
    vi.stubEnv("PRONTO_OPERATOR_MFA_REQUIRED", "0");
    vi.stubEnv("PRONTO_OPERATOR_SESSION_HOURS", "");
    mocks.query.mockResolvedValueOnce({ rows: [{ ...userRecord(), role: "operator", client_id: null }] });
    expect(await login("op@example.com", "pw")).toMatchObject({ status: "signed_in" });
    expect(jar.get("pronto_session")?.options?.maxAge).toBe(12 * 3600);
    const payload = decodeSession(jar.get("pronto_session")!.value)!;
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeGreaterThan(12 * 3600 - 5);
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(12 * 3600);
  });

  it("limits an operator without MFA to a short enrolment-only session when MFA is required", async () => {
    vi.stubEnv("PRONTO_OPERATOR_MFA_REQUIRED", "1");
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.query.mockResolvedValueOnce({ rows: [{ ...userRecord(), role: "operator", client_id: null }] });
    expect(await login("op@example.com", "pw")).toMatchObject({ status: "mfa_enrolment_required" });
    const payload = decodeSession(jar.get("pronto_session")!.value)!;
    expect(payload.scope).toBe("mfa_enrol");
    expect(jar.get("pronto_session")?.options?.maxAge).toBe(15 * 60);
    expect(mocks.recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "auth.login_mfa_enrolment_only" }));
  });

  it("issues only a challenge cookie to an enrolled operator until a code is verified", async () => {
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.getMfaState.mockResolvedValue({ enabled: true, pending: false, recoveryCodesRemaining: 10 });
    const operator = { ...userRecord(), role: "operator", client_id: null, session_version: 4 };
    mocks.query.mockResolvedValueOnce({ rows: [operator] });
    expect(await login("op@example.com", "pw")).toEqual({ status: "mfa_required" });
    expect(jar.has("pronto_session")).toBe(false);
    expect(decodeMfaChallenge(jar.get("pronto_mfa_challenge")!.value)).toMatchObject({ userId: "user-1", sv: 4 });

    mocks.query.mockResolvedValueOnce({ rows: [operator] });
    mocks.verifyMfaCode.mockResolvedValueOnce({ ok: false });
    expect(await completeMfaChallenge("000000")).toEqual({ status: "failed" });
    expect(jar.has("pronto_session")).toBe(false);

    mocks.query.mockResolvedValueOnce({ rows: [operator] });
    mocks.verifyMfaCode.mockResolvedValueOnce({ ok: true, method: "totp" });
    expect(await completeMfaChallenge("123456")).toMatchObject({ status: "signed_in", method: "totp" });
    expect(decodeSession(jar.get("pronto_session")!.value)).toMatchObject({ mfa: true, sv: 4 });
    expect(jar.has("pronto_mfa_challenge")).toBe(false);
    expect(mocks.verifyMfaCode).toHaveBeenLastCalledWith("user-1", "123456", { allowRecoveryCode: true });
  });

  it("revokes the session server-side on logout", async () => {
    jar.set("pronto_session", { value: encodeSession({ userId: "user-1", email: "owner@example.com", name: "Owner", role: "client", clientId: "client-1", sv: 3, exp: Math.floor(Date.now() / 1000) + 60 }) });
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await logout();
    expect(mocks.query).toHaveBeenCalledWith(
      "update users set session_version = session_version + 1 where id = $1 and session_version = $2", ["user-1", 3]);
    expect(jar.has("pronto_session")).toBe(false);
  });
});

function userRecord() {
  return {
    id: "user-1",
    client_id: "client-1",
    email: "owner@example.com",
    name: "Owner",
    role: "client",
    password_hash: "scrypt$salt$key",
    session_version: 1,
    created_at: new Date(),
  };
}
