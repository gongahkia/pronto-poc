// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
  }),
}));

import {
  changePassword, completeMfaChallenge, getMfaEnrolmentUser, getSessionUserFromToken, login, logout,
} from "@/lib/auth";
import { getPool, query } from "@/lib/db";
import { checkLoginAttempt, recordLoginFailure, recordLoginSuccess } from "@/lib/login-throttle";
import { MfaError, beginMfaEnrolment, confirmMfaEnrolment, requireRecentOperatorMfa } from "@/lib/mfa";
import { createConsoleOperator } from "@/lib/operator-console";
import { hashPassword } from "@/lib/password";
import { revokeSessionsAsOperator } from "@/lib/session-admin";
import { decodeSession } from "@/lib/session-token";
import { enterTenantContext } from "@/lib/tenant-context";
import { generateTotp } from "@/lib/totp";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
const PASSWORD = "Local fixture password only!";

// Several scrypt derivations per test: allow for a loaded machine.
suite("session revocation and operator MFA", { timeout: 30_000 }, () => {
  const users: string[] = [];
  let clientId: string;

  async function createUser(role: "operator" | "client") {
    const id = randomUUID(), email = `${id}@fixture.invalid`;
    await query(
      "insert into users(id,client_id,email,name,role,password_hash) values($1,$2,$3,'Fixture',$4,$5)",
      [id, role === "client" ? clientId : null, email, role, await hashPassword(PASSWORD)],
    );
    users.push(id);
    return { id, email };
  }
  const sessionToken = () => jar.get("pronto_session");

  beforeEach(async () => {
    jar.clear();
    enterTenantContext({ role: "operator", clientId: null });
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
    vi.stubEnv("PRONTO_LOGIN_THROTTLE", "0");
    clientId = randomUUID();
    await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$2,$1::text,'fnb','friendly')", [clientId, `Auth fixture ${clientId}`]);
  });
  afterEach(async () => {
    vi.useRealTimers();
    enterTenantContext({ role: "operator", clientId: null });
    const created = users.splice(0);
    await query("delete from audit_logs where actor_user_id=any($1::uuid[]) or target_id=any($1::uuid[])", [created]);
    await query("delete from users where id=any($1::uuid[])", [created]);
    await query("delete from clients where id=$1", [clientId]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await getPool().end();
  });

  it("logout bumps session_version so the copied token is rejected server-side", async () => {
    const owner = await createUser("client");
    expect(await login(owner.email, PASSWORD)).toMatchObject({ status: "signed_in" });
    const stolen = sessionToken()!;
    expect(await getSessionUserFromToken(stolen)).toMatchObject({ userId: owner.id });
    await logout();
    expect(sessionToken()).toBeUndefined();
    expect(await getSessionUserFromToken(stolen)).toBeNull();
    expect((await query("select session_version from users where id=$1", [owner.id])).rows[0].session_version).toBe(2);
  });

  it("password change revokes other sessions and re-issues the current one", async () => {
    const owner = await createUser("client");
    await login(owner.email, PASSWORD);
    const other = sessionToken()!;
    const actor = (await getSessionUserFromToken(other))!;
    expect(await changePassword(actor, "wrong password", "Another fixture password")).toEqual({ ok: false, reason: "invalid_current" });
    expect(await changePassword(actor, PASSWORD, "Another fixture password")).toEqual({ ok: true });
    expect(await getSessionUserFromToken(other)).toBeNull();
    expect(await getSessionUserFromToken(sessionToken())).toMatchObject({ userId: owner.id });
    expect(await login(owner.email, "Another fixture password")).toMatchObject({ status: "signed_in" });
  });

  it("limits an operator without MFA to enrolment, then requires codes for sign-in and sensitive actions", async () => {
    vi.stubEnv("PRONTO_OPERATOR_MFA_REQUIRED", "1");
    const operator = await createUser("operator");
    const owner = await createUser("client");

    // Password alone yields only the restricted enrolment session.
    expect(await login(operator.email, PASSWORD)).toMatchObject({ status: "mfa_enrolment_required" });
    const enrolToken = sessionToken()!;
    expect(decodeSession(enrolToken)?.scope).toBe("mfa_enrol");
    expect(await getSessionUserFromToken(enrolToken)).toBeNull();
    const enrolling = (await getMfaEnrolmentUser())!;
    expect(enrolling).toMatchObject({ userId: operator.id, role: "operator" });
    await expect(requireRecentOperatorMfa(enrolling, "123456")).rejects.toMatchObject({ code: "enrolment_required" });
    await expect(createConsoleOperator(enrolling, { name: "X", email: `${randomUUID()}@fixture.invalid`, password: PASSWORD }))
      .rejects.toBeInstanceOf(MfaError);

    // Enrol: secret generated server-side and stored encrypted, recovery codes stored hashed.
    const started = await beginMfaEnrolment(enrolling);
    const stored = (await query("select * from user_mfa_totp where user_id=$1", [operator.id])).rows[0];
    expect(stored.pending_secret_encrypted).toMatch(/^v2:\{"ciphertext":"pcv2:/);
    expect(JSON.stringify(stored)).not.toContain(started.secret);
    await expect(confirmMfaEnrolment(enrolling, "000000")).rejects.toBeInstanceOf(MfaError);
    const now = Date.now();
    const { recoveryCodes } = await confirmMfaEnrolment(enrolling, generateTotp(started.secret, now), now);
    expect(recoveryCodes).toHaveLength(10);
    const hashes = (await query<{ code_hash: string }>("select code_hash from user_mfa_recovery_codes where user_id=$1", [operator.id])).rows;
    expect(hashes).toHaveLength(10);
    expect(JSON.stringify(hashes)).not.toContain(recoveryCodes[0]);
    expect(await getSessionUserFromToken(enrolToken)).toBeNull();

    // Next sign-in: password gives a challenge only; the code completes it, once.
    jar.clear();
    expect(await login(operator.email, PASSWORD)).toEqual({ status: "mfa_required" });
    expect(sessionToken()).toBeUndefined();
    expect(await completeMfaChallenge("000000")).toEqual({ status: "failed" });
    expect(await completeMfaChallenge(recoveryCodes[0])).toMatchObject({ status: "signed_in", method: "recovery_code", recoveryCodesRemaining: 9 });
    const full = (await getSessionUserFromToken(sessionToken()))!;
    expect(full).toMatchObject({ userId: operator.id });
    jar.clear();
    await login(operator.email, PASSWORD);
    expect(await completeMfaChallenge(recoveryCodes[0])).toEqual({ status: "failed" });

    // Step-up: create_operator and revoke need a fresh, unused TOTP code.
    const nextCode = generateTotp(started.secret, Date.now() + 30_000);
    await expect(createConsoleOperator(full, { name: "Second", email: `${randomUUID()}@fixture.invalid`, password: PASSWORD }))
      .rejects.toMatchObject({ code: "required" });
    const created = await createConsoleOperator(full, { name: "Second", email: `${randomUUID()}@fixture.invalid`, password: PASSWORD, mfaCode: nextCode });
    users.push(created.id);
    await expect(createConsoleOperator(full, { name: "Third", email: `${randomUUID()}@fixture.invalid`, password: PASSWORD, mfaCode: nextCode }))
      .rejects.toMatchObject({ code: "invalid" });

    // Operator revokes a business owner's sessions; the owner's token stops working and it is audited.
    const ownerJar = new Map(jar);
    jar.clear();
    await login(owner.email, PASSWORD);
    const ownerToken = sessionToken()!;
    jar.clear();
    for (const [key, value] of ownerJar) jar.set(key, value);
    await expect(revokeSessionsAsOperator(full, { email: owner.email, reason: "lost phone" })).rejects.toBeInstanceOf(MfaError);
    expect(await getSessionUserFromToken(ownerToken)).toMatchObject({ userId: owner.id });
    // Move the clock two steps on so the next code is both current and newer than the last one used.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 90_000 });
    await revokeSessionsAsOperator(full, { email: owner.email, reason: "lost phone", mfaCode: generateTotp(started.secret) });
    vi.useRealTimers();
    expect(await getSessionUserFromToken(ownerToken)).toBeNull();
    const audit = (await query("select client_id,metadata from audit_logs where action='auth.sessions_revoked_by_operator' and target_id=$1", [owner.id])).rows;
    expect(audit).toEqual([{ client_id: clientId, metadata: { targetRole: "client", reason: "lost phone" } }]);
  });

  it("delays one account atomically under parallel guesses without blocking other accounts", async () => {
    vi.stubEnv("PRONTO_LOGIN_THROTTLE", "1");
    const email = `${randomUUID()}@example.test`, other = `${randomUUID()}@example.test`, ip = "198.51.100.23";
    const now = new Date("2026-01-01T00:00:00Z");
    try {
      const results = await Promise.all(Array.from({ length: 12 }, () => checkLoginAttempt({ email, ip, now })));
      // Five free attempts; the sixth sets a 2-second delay that the remaining parallel attempts must wait out.
      expect(results.filter((r) => r.allowed)).toHaveLength(6);
      expect(results.filter((r) => !r.allowed)).toEqual(Array(6).fill({ allowed: false, bucket: "account", retryAfterSeconds: 2 }));
      expect(await checkLoginAttempt({ email: other, ip: null, now })).toEqual({ allowed: true, delayMs: 0 });
      expect((await checkLoginAttempt({ email, ip: null, now: new Date(now.getTime() + 2000) })).allowed).toBe(true);
      await recordLoginSuccess({ email });
      expect(await checkLoginAttempt({ email, ip: null, now: new Date(now.getTime() + 2000) })).toEqual({ allowed: true, delayMs: 0 });
      for (let i = 0; i < 50; i += 1) await recordLoginFailure({ ip, now });
      expect(await checkLoginAttempt({ email: other, ip, now })).toMatchObject({ allowed: false, bucket: "ip" });
      const stored = await query("select key from auth_login_delays union all select key from auth_login_attempts where window_start>=$1", [now]);
      expect(JSON.stringify(stored.rows)).not.toContain(email);
      expect(JSON.stringify(stored.rows)).not.toContain(ip);
    } finally {
      await query("delete from auth_login_attempts where window_start>=$1 and window_start<$2", [now, new Date(now.getTime() + 86400000)]);
      await query("delete from auth_login_delays where updated_at<$1", [new Date(now.getTime() + 86400000)]);
    }
  });

  it("stores only a keyed hash of attempted emails in failed-login audit rows", async () => {
    const email = `${randomUUID()}@nobody.invalid`;
    expect(await login(email, "whatever")).toEqual({ status: "failed" });
    const rows = (await query("select metadata from audit_logs where action='auth.login_failed' and metadata->>'reason'='user_not_found' order by created_at desc limit 5")).rows;
    expect(JSON.stringify(rows)).not.toContain(email);
    expect(rows[0].metadata.emailHash).toMatch(/^[0-9a-f]{32}$/);
    await query("delete from audit_logs where action='auth.login_failed' and metadata->>'emailHash'=$1", [rows[0].metadata.emailHash]);
  });
});
