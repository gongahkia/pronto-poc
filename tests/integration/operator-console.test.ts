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
import {
  consoleBusinesses,
  consoleWork,
  consoleConnections,
  consoleInference,
  consoleOperations,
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
