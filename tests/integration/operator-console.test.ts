import { flushStaffNotifications } from "@/lib/staff-notifications";
import { DASHBOARD_ONLY_DETAIL } from "@/lib/self-serve/alerts";
import { onboardBusiness } from "@/lib/operator-onboarding";
import { addSupportNote } from "@/lib/business-support-notes";
import { pollConsoleHealth } from "@/lib/operator-health-poll";
import * as channelHealth from "@/lib/channels/health";
// @vitest-environment node
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getPool, query } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import type { SessionUser } from "@/lib/auth";
import { configurePrivatePilot } from "@/lib/private-pilot";
import { getWorkspaceUsage } from "@/lib/analytics/usage";
import {
  consoleBusinesses,
  consoleWork,
  consoleConnections,
  consoleInference,
  consoleOperations,
  consoleServiceLog,
  consoleBusiness,
  consoleAttention,
  consoleAction,
  consoleOperators,
  createConsoleOperator,
  readSupportTranscript,
} from "@/lib/operator-console";
import { verifyPassword } from "@/lib/password";
import * as dispatch from "@/lib/channels/dispatch";
const suite =
  process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("private operator console", () => {
  let actor: SessionUser,
    clients: string[],
    channel: string,
    conversation: string,
    outbound: string;
  const createdUsers: string[] = [];
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
    clients = [randomUUID(), randomUUID()];
    channel = randomUUID();
    conversation = randomUUID();
    outbound = randomUUID();
    actor = {
      userId: randomUUID(),
      role: "operator",
      clientId: null,
      name: "Founder",
      email: "founder@fixture.invalid",
    };
    await query(
      "insert into users(id,email,name,role,password_hash) values($1,$2,'Founder','operator','!')",
      [actor.userId, `${actor.userId}@fixture.invalid`],
    );
    for (const [index, id] of clients.entries())
      await query(
        "insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$2,$1::text,'fnb','PRIVATE PROFILE CANARY')",
        [id, `Console Fixture ${index} ${id}`],
      );
    await configurePrivatePilot(actor, {
      clientId: clients[0],
      dailyCallLimit: 10,
      dailyTokenLimit: 10000,
    });
    await query(
      'insert into channels(id,client_id,kind,name,credentials,settings) values($1,$2,\'instagram\',\'Fixture\',\'{"token":"CREDENTIAL CANARY"}\', \'{"connectionState":"connected","private":"SETTINGS CANARY"}\')',
      [channel, clients[0]],
    );
    await query(
      "insert into conversations(id,client_id,channel_id,external_thread_id,customer_name) values($1,$2,$3,'fixture','CUSTOMER NAME CANARY')",
      [conversation, clients[0], channel],
    );
    await query(
      "insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,metadata) values($1,$2,$3,'fixture','customer','TRANSCRIPT CANARY','{\"private\":\"MESSAGE METADATA CANARY\"}')",
      [clients[0], channel, conversation],
    );
    await query(
      "insert into outbound_messages(id,client_id,channel_id,conversation_id,external_thread_id,body,status,idempotency_key,last_error) values($1::uuid,$2,$3,$4,'fixture','OUTBOUND BODY CANARY','uncertain',$1::text,'RAW ERROR CANARY')",
      [outbound, clients[0], channel, conversation],
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=any($1::uuid[])", [clients]);
    await query("delete from audit_logs where actor_user_id=$1", [
      actor.userId,
    ]);
    await query("delete from users where id=any($1::uuid[])", [
      [actor.userId, ...createdUsers.splice(0)],
    ]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await getPool().end();
  });
  it("groups workspace activity by UTC day and counts duplicate deliveries once", async () => {
    const clientId = clients[0];
    const { rows: [message] } = await query<{ id: string }>(
      `insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,metadata)
       values($1,$2,$3,'fixture-reply','agent','Fixture reply','{"generationMode":"real"}') returning id`,
      [clientId, channel, conversation],
    );
    await query(`insert into outbound_messages(client_id,channel_id,conversation_id,external_thread_id,body,status,idempotency_key,metadata,sent_at)
      select $1,$2,$3,'fixture','Fixture reply','sent',gen_random_uuid()::text,jsonb_build_object('agentMessageId',$4::text),day
      from unnest(array['2026-12-04 01:00+08','2026-12-04 12:00+08']::timestamptz[]) as day`,
      [clientId, channel, conversation, message.id]);
    await query(`insert into agent_usage_events(client_id,provider,model,operation,metadata,created_at)
      values($1,'groq','fixture','generation','{"providerResponseId":"response-1"}','2026-12-04 01:00+08'),
        ($1,'groq','fixture','generation','{"providerResponseId":"response-1"}','2026-12-04 12:00+08'),
        ($1,'groq','fixture','embedding','{}','2026-12-04 12:00+08'),
        ($2,'groq','fixture','generation','{}','2026-12-04 12:00+08')`, [clientId, clients[1]]);

    enterTenantContext({ role: "client", clientId });
    const usage = await getWorkspaceUsage(clientId, "2026-12");
    expect(usage).toMatchObject({ deliveredReplies: 1, generationCalls: 1, embeddingCalls: 1 });
    expect(usage.daily).toHaveLength(31);
    expect(usage.daily.slice(2, 4)).toEqual([
      { date: "2026-12-03", deliveredReplies: 1, modelCalls: 1 },
      { date: "2026-12-04", deliveredReplies: 0, modelCalls: 0 },
    ]);
  });
  it("projects business health and reservations without loading transcripts or credentials", async () => {
    await query(
      "insert into private_pilot_usage(client_id,day,calls,reserved_tokens) values($1,(now() at time zone 'UTC')::date,2,1500)",
      [clients[0]],
    );
    const summary = await consoleBusinesses(actor, clients[0]);
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      paused: true,
      calls: 2,
      reserved_tokens: "1500",
      attention: 1,
    });
    const detail = await consoleBusiness(actor, clients[0]);
    expect(detail?.conversations).toHaveLength(1);
    expect(detail?.channels[0].connection_state).toBe("connected");
    for (const canary of [
      "TRANSCRIPT CANARY",
      "CREDENTIAL CANARY",
      "SETTINGS CANARY",
      "CUSTOMER NAME CANARY",
      "PRIVATE PROFILE CANARY",
      "RAW ERROR CANARY",
    ])
      expect(JSON.stringify(detail)).not.toContain(canary);
    expect(
      (await consoleBusiness(actor, clients[1]))?.conversations,
    ).toHaveLength(0);
    const attention = (await consoleAttention(actor)).find(
      (row) => row.id === outbound,
    );
    expect(attention).toMatchObject({
      client_id: clients[0],
      status: "uncertain",
    });
    expect(JSON.stringify(attention)).not.toContain("CANARY");
  });
  it("lists service errors, deliveries and setup events without their payloads", async () => {
    const error = randomUUID();
    const audit = randomUUID();
    await query(
      "insert into audit_logs(id,client_id,actor_user_id,action,target_type,metadata,created_at) values($1,$2,$3,'instagram.connection_saved','channel','{\"debug\":\"AUDIT CANARY\"}',now()-interval '2 seconds')",
      [audit, clients[0], actor.userId],
    );
    await query(
      "update outbound_messages set status='sent',updated_at=now()-interval '1 second' where id=$1",
      [outbound],
    );
    await query(
      "insert into error_events(id,client_id,event_name,source,message,metadata) values($1,$2,'outbox.flush_failed','outbound','RAW ERROR CANARY','{\"debug\":\"ERROR METADATA CANARY\"}')",
      [error, clients[0]],
    );
    try {
      const entries = (await consoleServiceLog(actor)).filter((row) => [error, outbound, audit].includes(row.id));
      expect(entries.map(({ event, level }) => ({ event, level }))).toEqual([
        { event: "outbox.flush_failed", level: "error" },
        { event: "outbound.sent", level: "info" },
        { event: "instagram.connection_saved", level: "info" },
      ]);
      expect(JSON.stringify(entries)).not.toContain("CANARY");
    } finally {
      await query("delete from error_events where id=$1", [error]);
    }
  });
  it("scopes work and projects service observations without sensitive payloads", async () => {
    const work = await consoleWork(actor, clients[0]);
    expect(work).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: outbound,
          client_id: clients[0],
          conversation_id: conversation,
        }),
      ]),
    );
    expect(await consoleWork(actor, clients[1])).toHaveLength(0);
    const connections = (await consoleConnections(actor)).filter(
      (c) => c.client_id === clients[0],
    );
    expect(connections[0]).toMatchObject({
      id: channel,
      connection_state: "connected",
    });
    const inference = await consoleInference(actor);
    const operations = await consoleOperations(actor);
    for (const canary of ["CANARY", "accessToken", "appSecret"])
      expect(
        JSON.stringify({ work, connections, inference, operations }),
      ).not.toContain(canary);
  });
  it("stores owner notes separately and returns them only through audited support", async () => {
    const ownerId = randomUUID();
    createdUsers.push(ownerId);
    await query(
      "insert into users(id,client_id,email,name,role,password_hash) values($1,$2,$3,'Owner','client','!')",
      [ownerId, clients[0], ownerId + "@fixture.invalid"],
    );
    await query(
      "insert into staff_permission_grants(client_id,user_id,permission) values($1,$2,'conversation.respond')",
      [clients[0], ownerId],
    );
    const owner: SessionUser = {
      userId: ownerId,
      clientId: clients[0],
      role: "client",
      name: "Owner",
      email: "owner@fixture.invalid",
    };
    enterTenantContext(owner);
    await addSupportNote(owner, conversation, "OWNER NOTE CANARY");
    await expect(
      addSupportNote(
        { ...owner, clientId: clients[1] },
        conversation,
        "Cross-business note",
      ),
    ).rejects.toThrow();
    await expect(
      addSupportNote(owner, conversation, "x".repeat(2001)),
    ).rejects.toThrow();
    enterTenantContext(actor);
    expect(
      JSON.stringify(await consoleBusiness(actor, clients[0])),
    ).not.toContain("OWNER NOTE CANARY");
    const result = await readSupportTranscript(actor, {
      clientId: clients[0],
      conversationId: conversation,
      reason: "Investigating owner feedback",
    });
    expect(result.notes[0]).toMatchObject({
      body: "OWNER NOTE CANARY",
      author_name: "Owner",
    });
    expect(result.messages).toHaveLength(1);
    await expect(
      query(
        "insert into business_support_notes(client_id,conversation_id,body) values($1,$2,'wrong business')",
        [clients[1], conversation],
      ),
    ).rejects.toThrow();
    const audit = await query(
      "select metadata from audit_logs where client_id=$1 and action='support.note_added'",
      [clients[0]],
    );
    expect(JSON.stringify(audit.rows)).not.toContain("OWNER NOTE CANARY");
  });
  it("bounds automatic health polling across tabs and checks the business scope", async () => {
    const check = vi
      .spyOn(channelHealth, "runChannelHealthCheck")
      .mockResolvedValue({
        status: "healthy",
        detail: "Synthetic check",
        checkedLive: true,
      });
    expect(
      await pollConsoleHealth(actor, { clientId: clients[0], id: channel }),
    ).toEqual({ checked: true });
    expect(
      await pollConsoleHealth(actor, { clientId: clients[0], id: channel }),
    ).toEqual({ checked: false });
    expect(check).toHaveBeenCalledOnce();
    await query(
      "update channels set last_health_check_at=now()-interval '2 minutes' where client_id=$1 and id=$2",
      [clients[0], channel],
    );
    check.mockRejectedValue(new Error("PRIVATE PROVIDER ERROR"));
    await Promise.all([
      pollConsoleHealth(actor, { clientId: clients[0], id: channel }),
      pollConsoleHealth(actor, { clientId: clients[0], id: channel }),
    ]);
    expect(check).toHaveBeenCalledTimes(2);
    const observed = await query(
      "select last_health_status,last_health_error from channels where client_id=$1 and id=$2",
      [clients[0], channel],
    );
    expect(observed.rows[0].last_health_status).toBe("degraded");
    expect(JSON.stringify(observed.rows)).not.toContain(
      "PRIVATE PROVIDER ERROR",
    );

    await expect(
      pollConsoleHealth(actor, { clientId: clients[1], id: channel }),
    ).rejects.toThrow();
    await expect(
      pollConsoleHealth(
        { ...actor, role: "client", clientId: clients[0] },
        { clientId: clients[0], id: channel },
      ),
    ).rejects.toThrow();
  });
  it("onboards a paused prepared business atomically and safely retries a lost response", async () => {
    const id = randomUUID();
    clients.push(id);
    const input = {
      requestId: id,
      name: "新店",
      ownerName: "Owner",
      ownerEmail: id + "@onboard.invalid",
      dailyCallLimit: 25,
      dailyTokenLimit: 30000,
    };
    const first = await onboardBusiness(actor, input);
    expect(first.clientId).toBe(id);
    const setting = await query(
      "select paused,daily_call_limit,daily_token_limit from private_pilot_settings where client_id=$1",
      [id],
    );
    expect(setting.rows[0]).toMatchObject({
      paused: true,
      daily_call_limit: 25,
      daily_token_limit: "30000",
    });
    expect(
      (
        await query(
          "select enabled from selfserve_settings where client_id=$1",
          [id],
        )
      ).rows[0].enabled,
    ).toBe(true);
    expect(
      (await query("select id from channels where client_id=$1", [id]))
        .rowCount,
    ).toBe(0);
    const retry = await onboardBusiness(actor, input);
    expect(retry.clientId).toBe(id);
    expect(retry.invitation.token).not.toBe(first.invitation.token);
    expect(
      (await query("select id from clients where id=$1", [id])).rowCount,
    ).toBe(1);
    const invites = await query(
      "select id,token_hash,revoked_at from workspace_invitations where client_id=$1",
      [id],
    );
    expect(invites.rowCount).toBe(2);
    expect(invites.rows.filter((i) => !i.revoked_at)).toHaveLength(1);
    expect(JSON.stringify(invites.rows)).not.toContain(retry.invitation.token);
    await expect(
      onboardBusiness(actor, { ...input, name: "Changed details" }),
    ).rejects.toThrow("differ");
  });
  it("rolls back the complete business setup when the invited email already has an account", async () => {
    const id = randomUUID();
    clients.push(id);
    const email = (
      await query<{ email: string }>("select email from users where id=$1", [
        actor.userId,
      ])
    ).rows[0].email;
    await expect(
      onboardBusiness(actor, {
        requestId: id,
        name: "Rollback fixture",
        ownerName: "Owner",
        ownerEmail: email,
      }),
    ).rejects.toThrow("already has an account");
    expect(
      (await query("select id from clients where id=$1", [id])).rowCount,
    ).toBe(0);
    expect(
      (await query("select id from audit_logs where client_id=$1", [id]))
        .rowCount,
    ).toBe(0);
  });
  it("requires a business-scoped transcript and persists an audit before returning minimal messages", async () => {
    await expect(
      readSupportTranscript(actor, {
        clientId: clients[1],
        conversationId: conversation,
        reason: "Investigating pilot delivery",
      }),
    ).rejects.toThrow("not found");
    await expect(
      readSupportTranscript(actor, {
        clientId: clients[0],
        conversationId: conversation,
        reason: "short",
      }),
    ).rejects.toThrow();
    expect(
      (
        await query(
          "select id from audit_logs where actor_user_id=$1 and action='support.transcript_viewed'",
          [actor.userId],
        )
      ).rowCount,
    ).toBe(0);
    const result = await readSupportTranscript(actor, {
      clientId: clients[0],
      conversationId: conversation,
      reason: "Investigating pilot delivery",
    });
    expect(result.messages[0].body).toBe("TRANSCRIPT CANARY");
    expect(JSON.stringify(result)).not.toContain("MESSAGE METADATA CANARY");
    expect(
      (
        await query(
          "select client_id,metadata from audit_logs where actor_user_id=$1 and action='support.transcript_viewed'",
          [actor.userId],
        )
      ).rows[0],
    ).toMatchObject({
      client_id: clients[0],
      metadata: { reason: "Investigating pilot delivery" },
    });
    await query(
      `insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body) select $1,$2,$3,'extra-'||n,'agent','Extra' from generate_series(1,105) n`,
      [clients[0], channel, conversation],
    );
    const bounded = await readSupportTranscript(actor, {
      clientId: clients[0],
      conversationId: conversation,
      reason: "Review the latest support context",
    });
    expect(bounded.messages).toHaveLength(100);
    expect(bounded.truncated).toBe(true);
  });
  it("denies merchants and public-demo deployments before console reads or writes", async () => {
    const merchant = {
      ...actor,
      role: "client" as const,
      clientId: clients[0],
    };
    await expect(consoleBusiness(merchant, clients[1])).rejects.toThrow(
      "Operator",
    );
    await expect(
      readSupportTranscript(merchant, {
        clientId: clients[0],
        conversationId: conversation,
        reason: "Investigating pilot delivery",
      }),
    ).rejects.toThrow("Operator");
    await expect(
      consoleAction(merchant, { action: "pause", clientId: clients[1] }),
    ).rejects.toThrow("Operator");
    await expect(createConsoleOperator(merchant, {})).rejects.toThrow(
      "Operator",
    );
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "1");
    await expect(consoleBusinesses(actor)).rejects.toThrow();
    await expect(consoleOperators(actor)).rejects.toThrow();
  });
  it("never retries uncertain deliveries or a delivery belonging to another business", async () => {
    const send = vi.spyOn(dispatch, "sendChannelText");
    await expect(
      consoleAction(actor, {
        action: "retry_outbound",
        clientId: clients[0],
        id: outbound,
      }),
    ).rejects.toThrow("no longer retryable");
    await query("update outbound_messages set status='failed' where id=$1", [
      outbound,
    ]);
    await expect(
      consoleAction(actor, {
        action: "retry_outbound",
        clientId: clients[1],
        id: outbound,
      }),
    ).rejects.toThrow("no longer retryable");
    await query(
      "update outbound_messages set attempt_count=2147483647 where id=$1",
      [outbound],
    );
    await expect(
      consoleAction(actor, {
        action: "retry_outbound",
        clientId: clients[0],
        id: outbound,
      }),
    ).resolves.toEqual({ status: "skipped" });
    expect(send).not.toHaveBeenCalled();
    expect(
      (
        await query("select status from outbound_messages where id=$1", [
          outbound,
        ])
      ).rows[0].status,
    ).toBe("failed");
  });
  it("explains stopped staff alerts, retries them with a note, and dismisses stopped work", async () => {
    const message = (await query<{ id: string }>("select id from messages where conversation_id=$1", [conversation])).rows[0].id;
    const escalation = (await query<{ id: string }>(
      "insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail) values($1,$2,$3,'human_requested','x') returning id",
      [clients[0], conversation, message])).rows[0].id;
    const staff = (await query<{ id: string }>(
      "insert into staff_notification_jobs(client_id,escalation_id,status,attempt_count,last_error) values($1,$2,'dead',1,'Both owner alert channels are off. The handover remains open.') returning id",
      [clients[0], escalation])).rows[0].id;
    const item = async (id: string) => (await consoleWork(actor, clients[0])).find((w) => w.id === id);
    expect(await item(staff)).toMatchObject({ kind: "staff", detail: "Both owner alert channels are off. The handover remains open." });
    await query("update staff_notification_jobs set last_error='provider said TOKEN CANARY' where id=$1", [staff]);
    expect((await item(staff))?.detail).toBe("The alert provider refused the message.");
    expect((await item(outbound))?.detail).toBeNull(); // raw delivery errors stay hidden

    await expect(consoleAction(actor, { action: "retry_staff", clientId: clients[0], id: staff })).rejects.toThrow(/reconciliation/);
    await consoleAction(actor, { action: "retry_staff", clientId: clients[0], id: staff, note: "Turned on email alerts" });
    expect((await query("select status,attempt_count from staff_notification_jobs where id=$1", [staff])).rows[0])
      .toEqual({ status: "pending", attempt_count: 0 });

    await query("update staff_notification_jobs set status='dead' where id=$1", [staff]);
    await expect(consoleAction(actor, { action: "dismiss", kind: "staff", clientId: clients[1], id: staff })).rejects.toThrow(/no longer stopped/);
    await expect(consoleAction(actor, { action: "dismiss", kind: "outbound", clientId: clients[0], id: outbound }))
      .rejects.toThrow(/no longer stopped/); // uncertain replies are reconciled, not dismissed
    await expect(consoleAction(actor, { action: "dismiss", kind: "staff", clientId: clients[0], id: staff }))
      .resolves.toEqual({ status: "cancelled" });
    expect(await item(staff)).toBeUndefined();
    const audit = await query("select metadata from audit_logs where actor_user_id=$1 and action='work.dismissed'", [actor.userId]);
    expect(audit.rows[0].metadata).toMatchObject({ from: "dead", to: "cancelled" });
  });
  it("keeps handover alerts in the dashboard only by default: the job closes and is not stopped work", async () => {
    vi.stubEnv("PRONTO_OWNER_EXTERNAL_ALERTS", "");
    try {
      const message = (await query<{ id: string }>("select id from messages where conversation_id=$1", [conversation])).rows[0].id;
      const escalation = (await query<{ id: string }>(
        "insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail) values($1,$2,$3,'human_requested','x') returning id",
        [clients[0], conversation, message])).rows[0].id;
      const job = (await query<{ id: string }>(
        "insert into staff_notification_jobs(client_id,escalation_id) values($1,$2) returning id", [clients[0], escalation])).rows[0].id;
      expect(await flushStaffNotifications(5, clients[0])).toMatchObject({ sent: 0, failed: 0 });
      expect((await query("select status,last_error from staff_notification_jobs where id=$1", [job])).rows[0])
        .toEqual({ status: "cancelled", last_error: DASHBOARD_ONLY_DETAIL });
      expect((await consoleWork(actor, clients[0])).find((w) => w.id === job)).toBeUndefined();
    } finally { vi.unstubAllEnvs(); }
  });
  it("reconciles an uncertain delivery without resending it, scoped to its business and audited", async () => {
    const send = vi.spyOn(dispatch, "sendChannelText");
    await expect(
      consoleAction(actor, { action: "resolve_uncertain", clientId: clients[1], id: outbound, resolution: "sent" }),
    ).rejects.toThrow("no longer awaiting reconciliation");
    await expect(
      consoleAction(actor, { action: "resolve_uncertain", clientId: clients[0], id: outbound }),
    ).rejects.toThrow("resolution is required");
    await expect(
      consoleAction(actor, { action: "resolve_uncertain", clientId: clients[0], id: outbound, resolution: "sent" }),
    ).resolves.toEqual({ status: "sent" });
    const row = (await query("select status,sent_at,last_error,metadata from outbound_messages where id=$1", [outbound])).rows[0];
    expect(row).toMatchObject({ status: "sent", last_error: null,
      metadata: { operatorReconciliation: expect.objectContaining({ resolution: "sent", actorUserId: actor.userId }) } });
    expect(row.sent_at).not.toBeNull();
    const audit = await query("select action,target_id,metadata from audit_logs where actor_user_id=$1 and action='outbound.uncertain_resolved'",
      [actor.userId]);
    expect(audit.rows).toEqual([{ action: "outbound.uncertain_resolved", target_id: outbound,
      metadata: { resolution: "sent", conversationId: conversation } }]);
    // Only an uncertain row can be reconciled; a resolved row is not reopened.
    await expect(
      consoleAction(actor, { action: "resolve_uncertain", clientId: clients[0], id: outbound, resolution: "dead" }),
    ).rejects.toThrow("no longer awaiting reconciliation");
    await query("update outbound_messages set status='uncertain',sent_at=null where id=$1", [outbound]);
    await expect(
      consoleAction(actor, { action: "resolve_uncertain", clientId: clients[0], id: outbound, resolution: "dead" }),
    ).resolves.toEqual({ status: "dead" });
    expect((await query("select status,last_error from outbound_messages where id=$1", [outbound])).rows[0])
      .toEqual({ status: "dead", last_error: "Operator confirmed the reply did not arrive." });
    expect(send).not.toHaveBeenCalled();
    expect((await consoleServiceLog(actor)).some(entry => entry.event === "outbound.uncertain_resolved")).toBe(true);
  });
  it("pauses only the requested business and cannot resume through the console action", async () => {
    await query(
      "update private_pilot_settings set paused=false where client_id=$1",
      [clients[0]],
    );
    await consoleAction(actor, { action: "pause", clientId: clients[0] });
    expect((await consoleBusiness(actor, clients[0]))?.settings?.paused).toBe(
      true,
    );
    await expect(
      consoleAction(actor, { action: "resume", clientId: clients[0] }),
    ).rejects.toThrow();
    expect((await consoleBusiness(actor, clients[1]))?.settings).toBeNull();
  });
  it("creates individually hashed operator accounts and audits without storing passwords in audit metadata", async () => {
    const password = "Local fixture password only!",
      email = `${randomUUID()}@fixture.invalid`;
    const result = await createConsoleOperator(actor, {
      name: "Second Founder",
      email,
      password,
    });
    createdUsers.push(result.id);
    const user = (
      await query(
        "select client_id,role,password_hash from users where id=$1",
        [result.id],
      )
    ).rows[0];
    expect(user).toMatchObject({ client_id: null, role: "operator" });
    expect(await verifyPassword(password, user.password_hash)).toBe(true);
    const audit = (
      await query(
        "select metadata from audit_logs where actor_user_id=$1 and action='operator.created'",
        [actor.userId],
      )
    ).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(password);
    expect(
      (await consoleOperators(actor)).some((row) => row.id === result.id),
    ).toBe(true);
  });
});
