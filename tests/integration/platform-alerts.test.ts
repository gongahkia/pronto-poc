// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool, query, transaction } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { initializeSelfServe, snapshot } from "@/lib/self-serve/store";
import { updateSettings } from "@/lib/self-serve/settings";
import { selfServeAlert } from "@/lib/self-serve/alerts";
import { createEscalation } from "@/lib/agent/engine";
import { enqueueStaffNotification, flushStaffNotifications } from "@/lib/staff-notifications";
import { runAlertChecks } from "@/lib/alert-checks";

const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;

type SentMail = { to: string; subject: string; text: string; idempotencyKey: string };

dbDescribe("platform alert email on owned PostgreSQL", () => {
  let client: string, owner: string, channel: string, conversation: string, message: string;
  let sent: SentMail[];
  const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ to: body.to[0], subject: body.subject, text: body.text,
      idempotencyKey: (init.headers as Record<string, string>)["Idempotency-Key"] });
    return new Response(JSON.stringify({ id: `resend-${sent.length}` }), { status: 200 });
  });
  const ownerEmail = () => `${owner}@owner.fixture.invalid`;
  const deliveries = async (kind: string, escalationId?: string) => (await query<{ status: string; recipient: string }>(
    `select status,recipient from platform_alert_deliveries where kind=$1 and ($2::uuid is null or escalation_id=$2) order by recipient`,
    [kind, escalationId ?? null])).rows;
  const backdate = (escalationId: string, minutes: number) => query(
    "update escalations set created_at=now()-make_interval(mins=>$2) where id=$1", [escalationId, minutes]);

  beforeEach(async () => {
    vi.stubEnv("PRONTO_SELF_SERVE_ENABLED", "1");
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("PRONTO_ALERT_RESEND_API_KEY", "re_fixture_not_live");
    vi.stubEnv("PRONTO_ALERT_FROM_ADDRESS", "alerts@pronto.fixture.invalid");
    vi.stubEnv("PRONTO_OPERATOR_ALERT_EMAILS", "ops-a@pronto.fixture.invalid,ops-b@pronto.fixture.invalid");
    sent = [];
    fetchFn.mockClear();
    vi.stubGlobal("fetch", fetchFn);
    enterTenantContext({ role: "operator", clientId: null });
    client = randomUUID(); owner = randomUUID(); channel = randomUUID(); conversation = randomUUID(); message = randomUUID();
    const pool = getPool();
    await pool.query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Alert Fixture Cafe',$1::text,'fnb','Helpful')", [client]);
    await pool.query("insert into users(id,client_id,email,name,role,password_hash) values($1,$2,$3,'Owner','client','!')", [owner, client, ownerEmail()]);
    await pool.query(`insert into staff_permission_grants(client_id,user_id,permission,granted_by)
      values($1,$2,'conversation.respond',$2),($1,$2,'escalation.policy.manage',$2)`, [client, owner]);
    await pool.query(`insert into workspace_invitations(client_id,email,name,token_hash,created_by,expires_at,accepted_at)
      values($1,$2,'Owner',$3,$4,now()+interval '1 day',now())`, [client, ownerEmail(), randomUUID(), owner]);
    await pool.query("insert into private_pilot_settings(client_id,daily_call_limit,daily_token_limit) values($1,100,100000)", [client]);
    await pool.query("insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','Cafe Instagram','active')", [channel, client]);
    await pool.query("insert into conversations(id,client_id,channel_id,external_thread_id,customer_handle) values($1,$2,$3,'ig-thread','jasmine.eats')",
      [conversation, client, channel]);
    await pool.query(`insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body)
      values($1,$2,$3,$4,$5,'customer','Secret request body for a table of 12')`, [message, client, channel, conversation, `in-${message}`]);
    await initializeSelfServe(client, owner);
    await pool.query("delete from platform_alert_throttles");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  afterAll(async () => { await getPool().end(); });

  async function escalate() {
    const escalation = await createEscalation({
      clientId: client, channelId: channel, conversationId: conversation, customerMessageId: message,
      customerMessage: "Secret request body for a table of 12", reasonCode: "unknown", reasonDetail: "Fixture", confidence: 1,
    });
    return escalation.escalationId!;
  }

  it("emails the verified owner of an Instagram-only workspace once when a handover is created", async () => {
    const escalationId = await escalate();
    await transaction((db) => enqueueStaffNotification(db, client, escalationId));
    expect(await flushStaffNotifications(25, client)).toMatchObject({ attempted: 1, sent: 1 });
    expect(await deliveries("owner_handover", escalationId)).toEqual([{ status: "sent", recipient: ownerEmail() }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ownerEmail(), subject: "Pronto handover: a customer needs you" });
    expect(sent[0].text).toContain("jasmine.eats on Cafe Instagram");
    expect(sent[0].text).toContain("https://www.instagram.com/direct/inbox/");
    expect(sent[0].text).toContain(`/client/conversations/${conversation}`);
    expect(sent[0].text).not.toContain("Secret request body");
    expect((await query("select owner_notification_status from escalations where id=$1", [escalationId])).rows[0])
      .toEqual({ owner_notification_status: "sent" });
    // A repeated call is idempotent and the customer is never messaged.
    expect(await selfServeAlert(escalationId, client)).toMatchObject({ status: "sent" });
    expect(sent).toHaveLength(1);
    expect((await query("select count(*)::int n from outbound_messages where conversation_id=$1", [conversation])).rows[0].n).toBe(0);
  });

  it("records a skipped alert when the platform sender is not configured", async () => {
    vi.stubEnv("PRONTO_ALERT_RESEND_API_KEY", "");
    const escalationId = await escalate();
    expect(await selfServeAlert(escalationId, client)).toMatchObject({ status: "skipped",
      detail: expect.stringContaining("not configured") });
    expect(await deliveries("owner_handover", escalationId)).toEqual([{ status: "skipped", recipient: ownerEmail() }]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("lets the owner turn handover email off and shows the setting in the workspace", async () => {
    enterTenantContext({ role: "client", clientId: client });
    expect((await snapshot(client)).ownerAlerts).toEqual({ email_enabled: true, recipients: [ownerEmail()], delivery_configured: true });
    await updateSettings(client, owner, { version: (await snapshot(client)).settings!.version, owner_email_alerts: false });
    expect((await snapshot(client)).ownerAlerts).toMatchObject({ email_enabled: false });
    enterTenantContext({ role: "operator", clientId: null });
    const escalationId = await escalate();
    expect(await selfServeAlert(escalationId, client)).toMatchObject({ status: "skipped" });
    await backdate(escalationId, 200);
    await runAlertChecks({ force: true });
    expect(await deliveries("owner_handover", escalationId)).toEqual([]);
    expect(await deliveries("owner_reminder", escalationId)).toEqual([]);
    // The operator safety net does not depend on the owner's email choice.
    expect((await deliveries("operator_stuck_handover", escalationId)).map((d) => d.status)).toEqual(["sent", "sent"]);
  });

  it("reminds the owner once, then alerts operators once, without resuming the AI", async () => {
    const escalationId = await escalate();
    await backdate(escalationId, 30);
    await runAlertChecks({ force: true });
    expect(await deliveries("owner_reminder", escalationId)).toEqual([]);

    await backdate(escalationId, 61);
    await runAlertChecks({ force: true });
    await runAlertChecks({ force: true });
    expect(await deliveries("owner_reminder", escalationId)).toEqual([{ status: "sent", recipient: ownerEmail() }]);
    expect(await deliveries("operator_stuck_handover", escalationId)).toEqual([]);
    const reminder = sent.filter((mail) => mail.to === ownerEmail());
    expect(reminder).toHaveLength(1);
    expect(reminder[0].text).toContain("still waiting for you (61 minutes so far)");

    await backdate(escalationId, 181);
    await runAlertChecks({ force: true });
    await runAlertChecks({ force: true });
    expect(await deliveries("owner_reminder", escalationId)).toHaveLength(1);
    expect(await deliveries("operator_stuck_handover", escalationId)).toEqual([
      { status: "sent", recipient: "ops-a@pronto.fixture.invalid" },
      { status: "sent", recipient: "ops-b@pronto.fixture.invalid" },
    ]);
    const operatorMail = sent.filter((mail) => mail.to.startsWith("ops-") && mail.text.includes(client));
    expect(operatorMail).toHaveLength(2);
    expect(operatorMail[0].text).toContain("Alert Fixture Cafe");
    expect(operatorMail[0].text).not.toContain("jasmine.eats");
    expect(operatorMail[0].text).not.toContain("Secret request body");
    expect(new Set(sent.map((mail) => mail.idempotencyKey)).size).toBe(sent.length);
    expect((await query("select status,ai_should_respond from conversations where id=$1", [conversation])).rows[0])
      .toEqual({ status: "escalated", ai_should_respond: false });
    expect((await query("select status from escalations where id=$1", [escalationId])).rows[0].status).toBe("open");
  });

  it("does not remind after a verified owner reply resolves the handover", async () => {
    const escalationId = await escalate();
    await query("update escalations set status='resolved',resolved_at=now() where id=$1", [escalationId]);
    await backdate(escalationId, 400);
    await runAlertChecks({ force: true });
    expect(await deliveries("owner_reminder", escalationId)).toEqual([]);
    expect(await deliveries("operator_stuck_handover", escalationId)).toEqual([]);
  });

  it("throttles operator health alerts per condition and never includes customer details", async () => {
    const deadMessage = randomUUID();
    await query(`insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body)
      values($1,$2,$3,$4,$5,'customer','Another secret body')`, [deadMessage, client, channel, conversation, `dead-${deadMessage}`]);
    await query(`insert into inbound_jobs(client_id,channel_id,conversation_id,message_id,status) values($1,$2,$3,$4,'dead')`,
      [client, channel, conversation, deadMessage]);
    const first = await runAlertChecks({ force: true });
    expect(first.healthConditions).toContain("inbound_dead");
    const health = () => sent.filter((mail) => mail.subject.includes("Inbound customer messages stopped"));
    expect(health()).toHaveLength(2);
    expect(health()[0].text).toMatch(/- Alert Fixture Cafe: 1/);
    expect(health()[0].text).toContain("/admin");
    expect(health()[0].text).not.toContain("jasmine.eats");
    expect(health()[0].text).not.toContain("secret body");

    expect((await runAlertChecks({ force: true })).healthConditions).not.toContain("inbound_dead");
    expect(health()).toHaveLength(2);

    await query("update platform_alert_throttles set last_attempt_at=now()-interval '61 minutes' where condition='inbound_dead'");
    expect((await runAlertChecks({ force: true })).healthConditions).toContain("inbound_dead");
    expect(health()).toHaveLength(4);
  });
});
