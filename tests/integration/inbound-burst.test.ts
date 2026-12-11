// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { query, getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { configurePrivatePilot, setPilotPaused } from "@/lib/private-pilot";
import { ingestInboundMessage } from "@/lib/channels/inbox";
import { processInboundJob } from "@/lib/channels/inbox-worker";
import { encryptedChannelCredentialValues } from "@/lib/channels/credentials";
import { aiExecutionProfile } from "@/lib/llm/execution-mode";
import * as engine from "@/lib/agent/engine";
import type { SessionUser } from "@/lib/auth";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("private pilot inbound burst control", () => {
  let client: string, channel: string, actor: SessionUser;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    for (const [key, value] of Object.entries({ PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_CUSTOMER_DEMO_ENABLED: "0",
      PRONTO_PILOT_INFERENCE_APPROVED: "1", GROQ_API_KEY: "fixture-only", PRONTO_SELF_SERVE_ENABLED: "1" })) vi.stubEnv(key, value);
    client = randomUUID(); channel = randomUUID(); const user = randomUUID();
    await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$1::text,$1::text,'fnb','Clear')", [client]);
    await query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@fixture.invalid','Operator','operator','!')", [user]);
    actor = { userId: user, role: "operator", clientId: null, email: "operator@fixture.invalid", name: "Operator" };
    await configurePrivatePilot(actor, { clientId: client, dailyCallLimit: 100, dailyTokenLimit: 100000 });
    const encrypted = encryptedChannelCredentialValues({ accessToken: "fixture-only", appSecret: "fixture-only" });
    await query(`insert into channels(id,client_id,kind,name,status,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,'instagram','Burst fixture','active','{"privatePilot":true,"authMode":"unified_login","connectionState":"connected"}',$3,$4,$5)`,
      [channel, client, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
    await query("insert into selfserve_settings(client_id,enabled) values($1,true)", [client]);
    await setPilotPaused(actor, client, false);
  });
  afterEach(async () => {
    vi.restoreAllMocks(); enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=$1", [client]);
    await query("delete from users where id=$1", [actor.userId]); vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });

  const dm = (id: string, text: string, sender = "customer-1") => ingestInboundMessage({ channelId: channel, channelKind: "instagram",
    externalMessageId: id, externalThreadId: sender, customerHandle: sender, text, raw: {} }, undefined, { debounceSeconds: 8 });
  const fixtureEngine = () => vi.spyOn(engine, "runAgentForMessage").mockImplementation(async input => {
    await query(`insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,metadata)
      values($1,$2,$3,$4,'agent',$5,$6)`, [input.clientId, input.channelId, input.conversationId, "answer-" + input.customerMessageId,
      "Fixture answer", { customerMessageId: input.customerMessageId, generationMode: "real", responseProvider: "fixture",
        pilotVersion: aiExecutionProfile()?.pilotVersion }]);
    return { action: "answered", responseText: "Fixture answer", reasonCode: "fixture", reasonDetail: "Offline fixture", confidence: 1, citedChunks: [] };
  });
  const jobs = async () => (await query<{ id: string; status: string; skip_reason: string | null; coalesced_into: string | null; held: boolean; bounded: boolean }>(
    `select id,status,skip_reason,coalesced_into,available_at>now() held,available_at<=created_at+interval '24 seconds' bounded
     from inbound_jobs where client_id=$1 order by sequence`, [client])).rows;

  it("stores every message of a burst and answers them in one model turn", async () => {
    const generation = fixtureEngine();
    const first = await dm("m1", "Hi");
    await dm("m2", "Are you open on Sunday?");
    await dm("m3", "And do you take bookings for 6?");
    expect((await query("select count(*)::int count from messages where client_id=$1 and sender_role='customer'", [client])).rows[0].count).toBe(3);
    // Each job is held for the debounce and the earliest one slides forward, within its bound.
    expect((await jobs()).every(job => job.held && job.bounded)).toBe(true);
    expect(await processInboundJob({ clientId: client })).toBeNull();

    await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
    expect(await processInboundJob({ clientId: client })).toMatchObject({ jobId: first.jobId, outcome: "answered" });
    expect(await processInboundJob({ clientId: client })).toBeNull();
    expect(generation).toHaveBeenCalledTimes(1);
    expect(generation.mock.calls[0][0]).toMatchObject({ customerMessageId: first.messageId,
      customerMessage: "Hi\nAre you open on Sunday?\nAnd do you take bookings for 6?" });
    expect(await jobs()).toEqual([
      expect.objectContaining({ id: first.jobId, status: "completed", skip_reason: null }),
      expect.objectContaining({ status: "skipped", skip_reason: "coalesced", coalesced_into: first.jobId }),
      expect.objectContaining({ status: "skipped", skip_reason: "coalesced", coalesced_into: first.jobId }),
    ]);
    expect((await query("select count(*)::int count from outbound_messages where client_id=$1", [client])).rows[0].count).toBe(1);

    // A message after the turn started gets its own turn.
    const later = await dm("m4", "Thanks!");
    await query("update inbound_jobs set available_at=now() where id=$1", [later.jobId]);
    expect(await processInboundJob({ clientId: client })).toMatchObject({ jobId: later.jobId, outcome: "answered" });
    expect(generation).toHaveBeenCalledTimes(2);
    expect(generation.mock.calls[1][0].customerMessage).toBe("Thanks!");
  });

  it("does not absorb messages from another sender or unsupported media", async () => {
    const generation = fixtureEngine();
    await dm("a1", "Hours?");
    await dm("b1", "Menu?", "customer-2");
    await ingestInboundMessage({ channelId: channel, channelKind: "instagram", externalMessageId: "a2", externalThreadId: "customer-1",
      customerHandle: "customer-1", text: "[Unsupported Instagram image message]", unsupportedMediaType: "image", raw: {} }, undefined, { debounceSeconds: 8 });
    await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
    for (let index = 0; index < 4; index += 1) await processInboundJob({ clientId: client });
    expect(generation.mock.calls.map(([input]) => input.customerMessage).sort()).toEqual(["Hours?", "Menu?"]);
    expect((await jobs()).filter(job => job.skip_reason === "coalesced")).toHaveLength(0);
  });

  it("hands over silently without a model call once a sender reaches the hourly turn cap", async () => {
    vi.stubEnv("PRONTO_SENDER_TURNS_PER_HOUR", "1");
    const generation = fixtureEngine();
    const first = await dm("c1", "Hours?");
    await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
    expect(await processInboundJob({ clientId: client })).toMatchObject({ jobId: first.jobId, outcome: "answered" });
    const second = await dm("c2", "Again?");
    await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
    expect(await processInboundJob({ clientId: client })).toMatchObject({ jobId: second.jobId, outcome: "escalated" });
    expect(generation).toHaveBeenCalledTimes(1);
    expect((await query("select reason_code from escalations where client_id=$1", [client])).rows).toEqual([{ reason_code: "sender_message_limit" }]);
    // The message is stored and no extra customer-facing reply is queued.
    expect((await query("select body from messages where id=$1", [second.messageId])).rows[0].body).toBe("Again?");
    expect((await query("select count(*)::int count from outbound_messages where client_id=$1", [client])).rows[0].count).toBe(1);
    const third = await dm("c3", "Hello?");
    await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
    expect(await processInboundJob({ clientId: client })).toMatchObject({ jobId: third.jobId, outcome: "skipped" });
    expect(generation).toHaveBeenCalledTimes(1);
  });
});
