// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth";
import { activateConnectedInstagram } from "@/lib/channel-activation";
import { completePilotInstagram, disconnectPilotInstagram, recheckPilotSubscription, retryBlockedActivations, startCustomerReplies, startPilotInstagram } from "@/lib/channels/instagram-pilot";
import { getPool, query } from "@/lib/db";
import { consoleServiceLog } from "@/lib/operator-console";
import { onboardBusiness } from "@/lib/operator-onboarding";
import { addCheckedTextRules } from "@/lib/self-serve/store";
import { enterTenantContext } from "@/lib/tenant-context";
import type { Channel } from "@/lib/types";
import { acceptWorkspaceInvitation } from "@/lib/workspace-invitations";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("onboarding after the invitation", () => {
  let operator: SessionUser, owner: SessionUser, client: string;
  let accounts: { id: string; username: string }[], scopes: string[], delivers: boolean;
  const created: string[] = [];
  const fetchFn = vi.fn<typeof fetch>();

  const invite = async () => {
    const id = randomUUID(), email = `${id}@fixture.invalid`;
    created.push(id);
    const { invitation } = await onboardBusiness(operator, { requestId: id, name: "Sample Bistro", ownerName: "Owner", ownerEmail: email });
    const user = await acceptWorkspaceInvitation({ token: invitation.token, email, password: `fixture-${randomUUID()}` });
    return { userId: user.id, clientId: id, role: "client", name: "Owner", email } as SessionUser;
  };
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    for (const [key, value] of Object.entries({ PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_PILOT_META_ENABLED: "1", PRONTO_CUSTOMER_DEMO_ENABLED: "0",
      PRONTO_PILOT_INFERENCE_APPROVED: "1", GROQ_API_KEY: "fixture-only", PRONTO_SELF_SERVE_ENABLED: "1", PRONTO_ENVIRONMENT: "",
      META_APP_ID: "1234", META_APP_SECRET: "fixture-app-secret-never-live", META_INSTAGRAM_CONFIG_ID: "5678",
      META_WEBHOOK_VERIFY_TOKEN: "fixture-webhook-token-over-32-characters" })) vi.stubEnv(key, value);
    const id = randomUUID();
    await query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@fixture.invalid','Operator','operator','!')", [id]);
    operator = { userId: id, clientId: null, role: "operator", name: "Operator", email: `${id}@fixture.invalid` };
    accounts = [{ id: String(Date.now()) + Math.floor(Math.random() * 1e6), username: "sample.bistro" }];
    scopes = ["instagram_basic", "instagram_manage_messages"]; delivers = true;
    let fields: string[] = [];
    fetchFn.mockReset(); fetchFn.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("oauth/access_token")) return Response.json({ access_token: "fixture-access-token" });
      if (path.endsWith("debug_token")) return Response.json({ data: { is_valid: true, app_id: "1234", user_id: "880", scopes, expires_at: 0 } });
      if (path.endsWith("/me")) return Response.json({ id: "881", client_business_id: "990" });
      if (path.endsWith("assigned_instagram_accounts")) return Response.json({ data: accounts });
      if (!delivers) return new Response("{}", { status: 503 });
      if (init?.method === "POST") { fields = ["messages", "message_edit"]; return Response.json({ success: true }); }
      return Response.json({ data: [{ id: "1234", subscribed_fields: fields }] });
    });
    owner = await invite(); client = owner.clientId!;
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=any($1::uuid[])", [created.splice(0)]);
    await query("delete from users where id=$1", [operator.userId]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });

  const connect = async (actor = owner) => {
    const started = await startPilotInstagram(actor);
    return completePilotInstagram(actor, { state: new URL(started.url).searchParams.get("state")!, nonce: started.nonce, code: "fixture-code" }, fetchFn);
  };
  const channel = async () => (await query<Channel>("select * from channels where client_id=$1", [client])).rows[0];
  const paused = async () => (await query<{ paused: boolean }>("select paused from private_pilot_settings where client_id=$1", [client])).rows[0].paused;
  const addRule = (text = "We open Tuesday to Sunday, 10am to 10pm.") => addCheckedTextRules({ query }, client, "Opening hours", [text], "hours");
  const start = () => startCustomerReplies(owner, client, fetchFn);

  it("goes from invitation to replies with only connect, a rule and start", async () => {
    expect(await connect()).toEqual({ subscribed: true, activated: true });
    expect(await channel()).toMatchObject({ status: "active", settings: { activation: "automatic", connectionState: "connected" } });
    expect(await paused()).toBe(true);
    await expect(start()).rejects.toThrow("Add at least one business rule");
    expect(await paused()).toBe(true);
    await addRule(); await start();
    expect(await paused()).toBe(false);
    expect((await query("select status from clients where id=$1", [client])).rows).toEqual([{ status: "live" }]);
    expect((await query("select action from audit_logs where client_id=$1 and action like 'channel.activated%'", [client])).rows)
      .toEqual([{ action: "channel.activated_automatically" }]);
  });

  it("keeps an unconfirmed account off, then switches it on when the owner checks or starts again", async () => {
    delivers = false;
    expect(await connect()).toEqual({ subscribed: false, activated: false, reason: "message_delivery" });
    expect((await channel()).status).toBe("draft");
    await addRule();
    await expect(start()).rejects.toThrow();
    expect(await paused()).toBe(true);
    delivers = true;
    expect(await recheckPilotSubscription(owner, (await channel()).id, fetchFn)).toBeNull();
    expect((await channel()).status).toBe("active");
    await disconnectPilotInstagram(owner, (await channel()).id);
    expect(await paused()).toBe(true);
    delivers = false; await connect(); delivers = true;
    await start();
    expect((await channel()).status).toBe("active");
    expect(await paused()).toBe(false);
  });

  it("stays off while rules conflict, and says so", async () => {
    await addRule(); await addRule("We are closed on Sundays.");
    const rules = (await query<{ id: string }>("select id from selfserve_rules where client_id=$1 order by id", [client])).rows;
    for (const rule of rules.slice(1)) await query(`insert into selfserve_conflicts(client_id,rule_a,rule_b,topic,status) values($1,$2,$3,'hours','open')`, [client, rules[0].id, rule.id]);
    expect(await connect()).toMatchObject({ activated: false, reason: "rules_not_ready" });
    await expect(start()).rejects.toThrow("conflicting rules");
    expect((await channel()).status).toBe("draft");
    expect(await consoleServiceLog(operator)).toContainEqual(expect.objectContaining({ client_id: client, event: "instagram.activation_blocked", level: "warning" }));
  });

  it("switches a blocked account on by itself once its rules are sorted out", async () => {
    await addRule(); await addRule("We are closed on Sundays.");
    const rules = (await query<{ id: string }>("select id from selfserve_rules where client_id=$1 order by id", [client])).rows;
    for (const rule of rules.slice(1)) await query(`insert into selfserve_conflicts(client_id,rule_a,rule_b,topic,status) values($1,$2,$3,'hours','open')`, [client, rules[0].id, rule.id]);
    await connect();
    const retry = () => retryBlockedActivations({ force: true, fetchFn });
    const calls = fetchFn.mock.calls.length;
    expect(await retry()).toBe(0);
    expect(fetchFn.mock.calls).toHaveLength(calls); // Meta isn't asked while the rules still conflict
    await query("update selfserve_conflicts set status='resolved' where client_id=$1", [client]);
    expect(await retry()).toBe(1);
    expect((await channel()).status).toBe("active");
    expect(await paused()).toBe(true);
    expect(await retry()).toBe(0);
  });

  it("retries unconfirmed message delivery hourly, and leaves other blocks and disconnected accounts alone", async () => {
    const retry = () => retryBlockedActivations({ force: true, fetchFn });
    const age = () => query("update audit_logs set created_at=created_at-interval '61 minutes' where client_id=$1", [client]);
    delivers = false; await connect();
    expect(await retry()).toBe(0);
    await age(); expect(await retry()).toBe(0); // still failing: recorded, so the next try is an hour away
    delivers = true; expect(await retry()).toBe(0);
    await age(); expect(await retry()).toBe(1);
    expect((await channel()).status).toBe("active");

    await disconnectPilotInstagram(owner, (await channel()).id);
    delivers = false; await connect(); delivers = true; await age();
    await query("update audit_logs set metadata='{\"reason\":\"not_ready\"}' where client_id=$1 and action='instagram.activation_blocked'", [client]);
    expect(await retry()).toBe(0);
    await query("update audit_logs set metadata='{\"reason\":\"message_delivery\"}' where client_id=$1 and action='instagram.activation_blocked'", [client]);
    await query("delete from staff_permission_grants where client_id=$1 and permission='channel.activate'", [client]);
    expect(await retry()).toBe(0);
    expect((await channel()).status).toBe("draft");
  });

  it("explains why an account can't be connected", async () => {
    const account = accounts[0];
    accounts = []; await expect(connect()).rejects.toMatchObject({ reason: "no_professional_account" });
    accounts = [account, { id: "222", username: "other" }]; await expect(connect()).rejects.toMatchObject({ reason: "several_accounts" });
    accounts = [account]; scopes = ["instagram_basic"]; await expect(connect()).rejects.toMatchObject({ reason: "permission_missing" });
    expect((await channel()).status).toBe("disabled");
    scopes = ["instagram_basic", "instagram_manage_messages"]; await connect();
    accounts = [{ id: "222", username: "other" }]; await expect(connect()).rejects.toMatchObject({ reason: "different_account" });
    accounts = [account]; await expect(connect(await invite())).rejects.toMatchObject({ constraint: "channels_private_instagram_account_idx" });
  });

  it("only lets the business's own permitted staff switch it on, and only just after a check", async () => {
    delivers = false; await connect();
    const { id } = await channel();
    await query(`update channels set last_health_status='healthy',last_health_check_at=now()-interval '1 hour',settings=settings||'{"connectionState":"connected"}' where client_id=$1`, [client]);
    const attempt = (actor: SessionUser) => activateConnectedInstagram({ actor, clientId: client, channelId: id });
    await expect(attempt(owner)).rejects.toMatchObject({ reason: "message_delivery" });
    await query("update channels set last_health_check_at=now() where client_id=$1", [client]);
    await expect(attempt(operator)).rejects.toThrow(); await expect(attempt(await invite())).rejects.toThrow();
    await query("delete from staff_permission_grants where client_id=$1 and user_id=$2 and permission='channel.activate'", [client, owner.userId]);
    await expect(attempt(owner)).rejects.toThrow();
    expect((await channel()).status).toBe("draft");
  });

  it("on staging, never switches on without a named tester, and keeps the tester on reconnecting", async () => {
    vi.stubEnv("PRONTO_ENVIRONMENT", "staging");
    expect(await connect()).toMatchObject({ activated: false, reason: "not_ready" });
    const { id } = await channel();
    await query(`insert into audit_logs(client_id,actor_user_id,action,target_type,target_id,metadata)
      values($1,$2,'channel.activated_by_operator','channel',$3,'{"stagingTest":{"username":"sample.tester"}}')`, [client, operator.userId, id]);
    expect(await connect()).toMatchObject({ activated: true });
    expect((await channel()).settings.stagingTest).toEqual({ username: "sample.tester" });
  });
});
