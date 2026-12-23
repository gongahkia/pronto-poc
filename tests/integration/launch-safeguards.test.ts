// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth";
import { liveBusinessUse } from "@/lib/llm/account-limits";
import { getPool, query } from "@/lib/db";
import { verifyPassword } from "@/lib/password";
import { createPasswordResetLink, resetPasswordWithLink } from "@/lib/password-reset";
import { enterTenantContext, getTenantContext } from "@/lib/tenant-context";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("password reset links and shared Groq use", () => {
  let operator: SessionUser, clients: string[], owner: string, email: string;
  const password = "a-new-fixture-password";
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1"); vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    clients = [randomUUID(), randomUUID()]; owner = randomUUID(); email = `${owner}@fixture.invalid`;
    for (const id of clients) await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Sample Bistro',$1::text,'fnb','Clear')", [id]);
    const id = randomUUID();
    await query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@fixture.invalid','Operator','operator','!')", [id]);
    await query("insert into users(id,client_id,email,name,role,password_hash) values($1,$2,$3,'Owner','client','!')", [owner, clients[0], email]);
    operator = { userId: id, clientId: null, role: "operator", name: "Operator", email: `${id}@fixture.invalid` };
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=any($1::uuid[])", [clients]);
    await query("delete from users where id=$1", [operator.userId]); vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });
  const link = () => createPasswordResetLink(operator, { clientId: clients[0], email: email.toUpperCase() });
  const user = async () => (await query<{ password_hash: string; session_version: number }>("select password_hash,session_version from users where id=$1", [owner])).rows[0];

  it("sets a new password once, signs out other devices and keeps no copy of the token", async () => {
    const { id, token } = await link(), before = await user();
    expect(JSON.stringify((await query("select * from password_reset_links where id=$1", [id])).rows)).not.toContain(token);
    const tries = await Promise.allSettled([1, 2].map(() => resetPasswordWithLink({ token, email, password })));
    expect(tries.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const after = await user();
    expect(await verifyPassword(password, after.password_hash)).toBe(true);
    expect(Number(after.session_version)).toBe(Number(before.session_version) + 1);
    expect((await query("select action from audit_logs where client_id=$1 order by created_at", [clients[0]])).rows.map(row => row.action))
      .toEqual(["auth.password_reset_link_created", "auth.password_reset"]);
  });

  it("refuses replaced, expired, mistyped and short attempts, leaving the password alone", async () => {
    const first = await link(), second = await link();
    await expect(resetPasswordWithLink({ token: first.token, email, password })).rejects.toThrow("invalid");
    await expect(resetPasswordWithLink({ token: second.token, email: "someone@fixture.invalid", password })).rejects.toThrow("invalid");
    await expect(resetPasswordWithLink({ token: second.token, email, password: "short" })).rejects.toThrow();
    await query("update password_reset_links set expires_at=now() where id=$1", [second.id]);
    await expect(resetPasswordWithLink({ token: second.token, email, password })).rejects.toThrow("invalid");
    expect((await user()).password_hash).toBe("!");
  });

  it("only lets operators create links, and only for someone in that business", async () => {
    await expect(createPasswordResetLink({ ...operator, role: "client", clientId: clients[0] }, { clientId: clients[0], email })).rejects.toThrow("Operator");
    await expect(createPasswordResetLink(operator, { clientId: clients[1], email })).rejects.toThrow("No one");
    await expect(createPasswordResetLink(operator, { clientId: clients[0], email: operator.email })).rejects.toThrow("No one");
  });

  it("counts the last 24 hours for businesses with replies on, from any session", async () => {
    const model = "share-fixture";
    for (const [index, id] of clients.entries()) {
      await query("insert into private_pilot_settings(client_id,daily_call_limit,daily_token_limit,paused) values($1,100,100000,$2)", [id, index === 1]);
      await query(`insert into channels(client_id,kind,name,status,settings) values($1,'instagram','Fixture','active','{"privatePilot":true}')`, [id]);
      await query(`insert into agent_usage_events(client_id,provider,model,operation,created_at)
        select $1,'groq',$2,'generation',now()-make_interval(hours => hours) from unnest(array[1,2,25]) hours`, [id, model]);
    }
    enterTenantContext({ role: "client", clientId: clients[1] });
    const live = await liveBusinessUse("groq", model);
    expect(live.filter(business => clients.includes(business.clientId))).toEqual([{ clientId: clients[0], used: 2 }]);
    expect(getTenantContext()).toEqual({ role: "client", clientId: clients[1] });
  });
});
