// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool, query } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import type { SessionUser } from "@/lib/auth";
import { consoleEraseCustomer } from "@/lib/operator-console";
import {
  CustomerEraseError,
  customerEraseConfirmation,
  customerIdentifierHash,
  eraseCustomer,
  runRetentionSweep,
} from "@/lib/privacy-erase";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;

type Seeded = Record<string, string> & { conversation: string; thread: string };

// Every table that can hold data about one customer, and the column used to
// find the seeded row again.
const DELETED_TABLES = [
  ["conversations", "conversation"],
  ["messages", "customerMessage"],
  ["messages", "agentMessage"],
  ["inbound_jobs", "inboundJob"],
  ["escalations", "escalation"],
  ["staff_notification_jobs", "staffJob"],
  ["selfserve_alert_deliveries", "alertDelivery"],
  ["outbound_messages", "outbound"],
  ["outbound_messages", "orphanOutbound"],
  ["agent_traces", "trace"],
  ["csat_responses", "csat"],
  ["knowledge_review_items", "reviewItem"],
  ["business_support_notes", "supportNote"],
  ["selfserve_owner_replies", "ownerReply"],
  ["metric_events", "metric"],
  ["error_events", "errorEvent"],
  ["client_insight_snapshots", "insight"],
] as const;

async function exists(table: string, id: string) {
  return Boolean((await query(`select 1 from ${table} where id=$1`, [id])).rowCount);
}

async function seedCustomer(input: {
  clientId: string;
  channelId: string;
  thread: string;
  username: string;
  label: string;
  at?: string;
}): Promise<Seeded> {
  const { clientId, channelId, thread, label } = input;
  const at = input.at ?? new Date().toISOString();
  const one = async (sql: string, values: unknown[]) =>
    (await query<{ id: string }>(sql, values)).rows[0].id;
  const conversation = await one(
    `insert into conversations(client_id,channel_id,external_thread_id,customer_name,customer_handle,instagram_profile,last_message_at,created_at)
     values($1,$2,$3,$4,$3,$5,$6,$6) returning id`,
    [clientId, channelId, thread, `NAME ${label}`, { username: input.username, name: `PROFILE ${label}` }, at],
  );
  const customerMessage = await one(
    `insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,created_at)
     values($1,$2,$3,$4,'customer',$5,$6) returning id`,
    [clientId, channelId, conversation, `${label}-in`, `BODY ${label}`, at],
  );
  const agentMessage = await one(
    `insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,created_at)
     values($1,$2,$3,$4,'agent',$5,$6) returning id`,
    [clientId, channelId, conversation, `${label}-out`, `REPLY ${label}`, at],
  );
  const inboundJob = await one(
    "insert into inbound_jobs(client_id,channel_id,conversation_id,message_id,status,created_at) values($1,$2,$3,$4,'completed',$5) returning id",
    [clientId, channelId, conversation, customerMessage, at],
  );
  const escalation = await one(
    "insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail) values($1,$2,$3,'human_request',$4) returning id",
    [clientId, conversation, customerMessage, `DETAIL ${label}`],
  );
  const staffJob = await one(
    "insert into staff_notification_jobs(client_id,escalation_id,status) values($1,$2,'sent') returning id",
    [clientId, escalation],
  );
  const alertDelivery = await one(
    "insert into selfserve_alert_deliveries(client_id,escalation_id,kind,destination,status) values($1,$2,'email','owner@fixture.invalid','sent') returning id",
    [clientId, escalation],
  );
  const outbound = await one(
    `insert into outbound_messages(client_id,channel_id,conversation_id,escalation_id,external_thread_id,body,status,idempotency_key,created_at)
     values($1,$2,$3,$4,$5,$6,'sent',gen_random_uuid()::text,$7) returning id`,
    [clientId, channelId, conversation, escalation, thread, `OUTBOUND ${label}`, at],
  );
  const orphanOutbound = await one(
    `insert into outbound_messages(client_id,channel_id,external_thread_id,body,status,idempotency_key,created_at)
     values($1,$2,$3,$4,'sent',gen_random_uuid()::text,$5) returning id`,
    [clientId, channelId, thread, `ORPHAN ${label}`, at],
  );
  const trace = await one(
    "insert into agent_traces(client_id,conversation_id,customer_message_id,status,steps) values($1,$2,$3,'answered',$4) returning id",
    [clientId, conversation, customerMessage, JSON.stringify([{ text: `TRACE ${label}` }])],
  );
  const csat = await one(
    "insert into csat_responses(client_id,conversation_id,message_id,score,comment) values($1,$2,$3,5,$4) returning id",
    [clientId, conversation, agentMessage, `CSAT ${label}`],
  );
  const reviewItem = await one(
    "insert into knowledge_review_items(client_id,conversation_id,message_id,reason_code,question) values($1,$2,$3,'no_source',$4) returning id",
    [clientId, conversation, customerMessage, `QUESTION ${label}`],
  );
  const supportNote = await one(
    "insert into business_support_notes(client_id,conversation_id,body) values($1,$2,$3) returning id",
    [clientId, conversation, `NOTE ${label}`],
  );
  const ownerReply = await one(
    "insert into selfserve_owner_replies(client_id,channel_id,external_message_id,external_thread_id,occurred_at) values($1,$2,$3,$4,$5) returning id",
    [clientId, channelId, `${label}-owner`, thread, at],
  );
  const metric = await one(
    "insert into metric_events(client_id,event_type,value,metadata) values($1,'csat_submitted',5,$2) returning id",
    [clientId, { conversationId: conversation, messageId: agentMessage }],
  );
  const errorEvent = await one(
    "insert into error_events(event_name,source,client_id,channel_id,message,metadata) values('outbox.flush_failed','outbound',$1,$2,'fixture failure',$3) returning id",
    [clientId, channelId, { conversationId: conversation, outboundMessageId: outbound }],
  );
  const insight = await one(
    `insert into client_insight_snapshots(client_id,window_days,fingerprint,status,provider,model,payload,sample_count)
     values($1,30,$2,'ready','mock','fixture',$3,1) returning id`,
    [clientId, `fingerprint-${label}`, { conversations: [{ id: conversation, summary: `INSIGHT ${label}` }] }],
  );
  const usage = await one(
    `insert into agent_usage_events(client_id,conversation_id,message_id,channel_id,provider,model,operation,input_tokens,output_tokens,estimated_cost_usd,metadata)
     values($1,$2,$3,$4,'groq','fixture','generation',100,20,0.001,$5) returning id`,
    [clientId, conversation, agentMessage, channelId, { purpose: "reply", customerMessageId: customerMessage, providerResponseId: `resp-${label}` }],
  );
  const audit = await one(
    "insert into audit_logs(client_id,action,target_type,target_id,metadata) values($1,'support.transcript_viewed','conversation',$2,$3) returning id",
    [clientId, conversation, { reason: `REASON ${label}` }],
  );
  return {
    conversation, thread, customerMessage, agentMessage, inboundJob, escalation, staffJob, alertDelivery,
    outbound, orphanOutbound, trace, csat, reviewItem, supportNote, ownerReply, metric, errorEvent,
    insight, usage, audit,
  };
}

async function expectUntouched(seeded: Seeded, label: string) {
  for (const [table, key] of DELETED_TABLES)
    expect(await exists(table, seeded[key]), `${label}: ${table}.${key}`).toBe(true);
  const usage = await query<{ conversation_id: string | null; metadata: Record<string, unknown> }>(
    "select conversation_id,metadata from agent_usage_events where id=$1",
    [seeded.usage],
  );
  expect(usage.rows[0]).toMatchObject({ conversation_id: seeded.conversation, metadata: { customerMessageId: seeded.customerMessage } });
  const audit = await query<{ metadata: Record<string, unknown> }>("select metadata from audit_logs where id=$1", [seeded.audit]);
  expect(audit.rows[0].metadata).toEqual({ reason: `REASON ${label}` });
  const conversation = await query<{ instagram_profile: Record<string, unknown> }>(
    "select instagram_profile from conversations where id=$1",
    [seeded.conversation],
  );
  expect(conversation.rows[0].instagram_profile).toMatchObject({ name: `PROFILE ${label}` });
}

async function expectErased(seeded: Seeded, label: string) {
  for (const [table, key] of DELETED_TABLES)
    expect(await exists(table, seeded[key]), `${label}: ${table}.${key}`).toBe(false);
  const usage = await query<{ conversation_id: string | null; message_id: string | null; metadata: Record<string, unknown>; input_tokens: number }>(
    "select conversation_id,message_id,metadata,input_tokens from agent_usage_events where id=$1",
    [seeded.usage],
  );
  expect(usage.rows[0]).toEqual({ conversation_id: null, message_id: null, metadata: { purpose: "reply" }, input_tokens: 100 });
  const audit = await query<{ metadata: Record<string, unknown> }>("select metadata from audit_logs where id=$1", [seeded.audit]);
  expect(audit.rows[0].metadata).toEqual({ redacted: "customer_erased" });
}

suite("customer privacy erasure", { timeout: 30_000 }, () => {
  let actor: SessionUser;
  let clients: string[];
  let channelA: string;
  let channelB: string;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
    vi.stubEnv("PRONTO_RETENTION_DAYS", "");
    clients = [randomUUID(), randomUUID()];
    actor = { userId: randomUUID(), role: "operator", clientId: null, name: "Founder", email: "founder@fixture.invalid" };
    await query("insert into users(id,email,name,role,password_hash) values($1,$2,'Founder','operator','!')", [
      actor.userId,
      `${actor.userId}@fixture.invalid`,
    ]);
    for (const [index, id] of clients.entries())
      await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$2,$1::text,'fnb','Friendly')", [id, `Erase Fixture ${index}`]);
    channelA = (await query<{ id: string }>(
      "insert into channels(client_id,kind,name,status) values($1,'instagram','Fixture IG','active') returning id",
      [clients[0]],
    )).rows[0].id;
    channelB = (await query<{ id: string }>(
      "insert into channels(client_id,kind,name,status) values($1,'instagram','Fixture IG B','active') returning id",
      [clients[1]],
    )).rows[0].id;
    await query("delete from worker_heartbeats where name='privacy-retention-sweep'");
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from error_events where client_id=any($1::uuid[])", [clients]);
    await query("delete from clients where id=any($1::uuid[])", [clients]);
    await query("delete from audit_logs where actor_user_id=$1", [actor.userId]);
    await query("delete from users where id=$1", [actor.userId]);
    await query("delete from worker_heartbeats where name='privacy-retention-sweep'");
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await getPool().end();
  });

  it("erases one customer across every table and leaves other customers and businesses untouched", async () => {
    const target = await seedCustomer({ clientId: clients[0], channelId: channelA, thread: "17890000000000001", username: "target.diner", label: "TARGET" });
    const neighbour = await seedCustomer({ clientId: clients[0], channelId: channelA, thread: "17890000000000002", username: "other.diner", label: "NEIGHBOUR" });
    // Same thread id and handle in another business must never be matched.
    const otherBusiness = await seedCustomer({ clientId: clients[1], channelId: channelB, thread: "17890000000000001", username: "target.diner", label: "OTHERBIZ" });

    const preview = await consoleEraseCustomer(actor, {
      action: "erase_customer", clientId: clients[0], channelKind: "instagram", customerHandle: "@Target.Diner", dryRun: true,
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.counts).toMatchObject({ conversations: 1, messages: 2, outbound_messages: 2, escalations: 1 });
    await expectUntouched(target, "TARGET");

    await expect(consoleEraseCustomer(actor, {
      action: "erase_customer", clientId: clients[0], channelKind: "instagram", customerHandle: "@Target.Diner", confirm: "ERASE",
    })).rejects.toBeInstanceOf(CustomerEraseError);
    await expectUntouched(target, "TARGET");

    const result = await consoleEraseCustomer(actor, {
      action: "erase_customer", clientId: clients[0], channelKind: "instagram", customerHandle: "@Target.Diner",
      confirm: customerEraseConfirmation("@Target.Diner"),
    });
    expect(result.counts).toEqual({
      conversations: 1, messages: 2, inbound_jobs: 1, outbound_messages: 2, escalations: 1, staff_notification_jobs: 1,
      selfserve_alert_deliveries: 1, agent_traces: 1, csat_responses: 1, knowledge_review_items: 1,
      business_support_notes: 1, customer_demo_sessions: 0, selfserve_owner_replies: 1, metric_events: 1, error_events: 1,
      client_insight_snapshots: 1, email_suppressions: 0, agent_usage_events_detached: 1, audit_logs_redacted: 1,
    });
    await expectErased(target, "TARGET");
    await expectUntouched(neighbour, "NEIGHBOUR");
    await expectUntouched(otherBusiness, "OTHERBIZ");

    const audit = await query<{ action: string; actor_user_id: string; target_id: string | null; metadata: Record<string, unknown> }>(
      "select action,actor_user_id,target_id,metadata from audit_logs where client_id=$1 and action like 'customer.%' order by created_at",
      [clients[0]],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(["customer.erase_previewed", "customer.erased"]);
    const erased = audit.rows[1];
    expect(erased).toMatchObject({ actor_user_id: actor.userId, target_id: null });
    expect(erased.metadata).toMatchObject({
      trigger: "operator", identifierKind: "customer_handle",
      identifierHash: customerIdentifierHash(clients[0], "customer_handle", "target.diner"),
      counts: { conversations: 1 },
    });
    const serialized = JSON.stringify(audit.rows).toLowerCase();
    for (const secret of ["target.diner", "17890000000000001", "name target", "profile target", "body target"])
      expect(serialized).not.toContain(secret);

    // Erasing again by thread id is idempotent and still audited.
    const again = await eraseCustomer(actor, {
      clientId: clients[0], channelId: channelA, externalThreadId: "17890000000000001",
      confirm: customerEraseConfirmation("17890000000000001"),
    });
    expect(again.counts.conversations).toBe(0);
    await expectUntouched(neighbour, "NEIGHBOUR");
  });

  it("refuses on the protected public demo and for business accounts", async () => {
    const target = await seedCustomer({ clientId: clients[0], channelId: channelA, thread: "17890000000000009", username: "demo.diner", label: "DEMO" });
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "protected-demo");
    await expect(eraseCustomer(actor, {
      clientId: clients[0], channelId: channelA, externalThreadId: "17890000000000009", confirm: "ERASE 17890000000000009",
    })).rejects.toThrow(/protected public demo/);
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
    await expect(consoleEraseCustomer({ ...actor, role: "client", clientId: clients[0] }, {
      clientId: clients[0], channelId: channelA, externalThreadId: "17890000000000009", confirm: "ERASE 17890000000000009",
    })).rejects.toThrow(/Operator access/);
    await expectUntouched(target, "DEMO");
  });

  it("retention sweep erases only conversations older than the period, in batches, and audits in aggregate", async () => {
    // A ten-year period keeps the cutoff far behind any other fixture data in this database.
    vi.stubEnv("PRONTO_RETENTION_DAYS", "3650");
    const oldAt = "2001-01-01T00:00:00Z";
    const oldA1 = await seedCustomer({ clientId: clients[0], channelId: channelA, thread: "old-a1", username: "old.a1", label: "OLDA1", at: oldAt });
    const oldA2 = await seedCustomer({ clientId: clients[0], channelId: channelA, thread: "old-a2", username: "old.a2", label: "OLDA2", at: oldAt });
    const oldB = await seedCustomer({ clientId: clients[1], channelId: channelB, thread: "old-b", username: "old.b", label: "OLDB", at: oldAt });
    const recent = await seedCustomer({ clientId: clients[0], channelId: channelA, thread: "recent-a", username: "recent.a", label: "RECENT" });

    vi.stubEnv("PRONTO_RETENTION_DAYS", "0");
    expect(await runRetentionSweep()).toEqual({ status: "disabled" });
    await expectUntouched(oldA1, "OLDA1");

    vi.stubEnv("PRONTO_RETENTION_DAYS", "3650");
    const result = await runRetentionSweep({ batchSize: 1 });
    expect(result).toMatchObject({ status: "completed", retentionDays: 3650 });
    expect(result.status === "completed" && result.conversations).toBeGreaterThanOrEqual(3);
    await expectErased(oldA1, "OLDA1");
    await expectErased(oldA2, "OLDA2");
    await expectErased(oldB, "OLDB");
    await expectUntouched(recent, "RECENT");

    const audits = await query<{ client_id: string; metadata: { trigger: string; counts: { conversations: number } } }>(
      "select client_id,metadata from audit_logs where client_id=any($1::uuid[]) and action='customer.retention_erased'",
      [clients],
    );
    const perClient = new Map<string, number>();
    for (const row of audits.rows) perClient.set(row.client_id, (perClient.get(row.client_id) ?? 0) + row.metadata.counts.conversations);
    expect(perClient.get(clients[0])).toBe(2);
    expect(perClient.get(clients[1])).toBe(1);
    expect(JSON.stringify(audits.rows)).not.toMatch(/OLDA|old\.a|old-a/);

    // Throttled to at most once per hour; an hour later it runs again.
    expect(await runRetentionSweep()).toEqual({ status: "throttled" });
    const later = await runRetentionSweep({ now: new Date(Date.now() + 3_600_001) });
    expect(later.status).toBe("completed");
    await expectUntouched(recent, "RECENT");
  });
});
