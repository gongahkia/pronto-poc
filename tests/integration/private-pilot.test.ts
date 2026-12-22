// @vitest-environment node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { query, getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertAccountCapacity, readAccountLimits, recordAccountLimit } from "@/lib/llm/account-limits";
import { assertPilotActivation, configurePrivatePilot, pilotExecutionProfile, ProviderAccountReserveError, reservePilotModelCall, setPilotPaused } from "@/lib/private-pilot";
import { aiExecutionProfile, withAiExecutionProfile } from "@/lib/llm/execution-mode";
import { freeProviderApiKey } from "@/lib/llm/free-providers";
import { withAgentTurn, runTurnModelCall } from "@/lib/agent/turn-budget";
import { ingestInboundMessage } from "@/lib/channels/inbox";
import { enqueueOutboundMessage, flushOutboundMessage } from "@/lib/channels/outbox";
import * as dispatch from "@/lib/channels/dispatch";
import type { SessionUser } from "@/lib/auth";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("private tenant inference and reply controls", () => {
  let client: string, other: string, actor: SessionUser, channel: string;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1"); vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    vi.stubEnv("PRONTO_PILOT_INFERENCE_APPROVED", "1"); vi.stubEnv("GROQ_API_KEY", "fixture-only");
    client = randomUUID(); other = randomUUID(); channel = randomUUID(); const user = randomUUID();
    for (const id of [client, other]) await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$1::text,$1::text,'fnb','Clear')", [id]);
    await query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@fixture.invalid','Operator','operator','!')", [user]);
    actor = { userId: user, role: "operator", clientId: null, email: "operator@fixture.invalid", name: "Operator" };
    await configurePrivatePilot(actor, { clientId: client, dailyCallLimit: 3, dailyTokenLimit: 10000 });
  });
  afterEach(async () => {
    vi.restoreAllMocks(); enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=any($1::uuid[])", [[client, other]]);
    await query("delete from users where id=$1", [actor.userId]); vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });
  it("authorises Groq only inside the configured tenant profile without demo/free-tier bypass", async () => {
    const profile = (await pilotExecutionProfile(client))!;
    expect(profile.retrievalMode).toBe("local_text"); expect(profile.syntheticDemo).toBeUndefined();
    expect(await pilotExecutionProfile(other)).toBeNull();
    expect(withAiExecutionProfile(profile, () => freeProviderApiKey("groq", client))).toBe("fixture-only");
    expect(() => withAiExecutionProfile(profile, () => freeProviderApiKey("groq", other))).toThrow();
    expect(() => freeProviderApiKey("groq", client)).toThrow();
    vi.stubEnv("PRONTO_PILOT_INFERENCE_APPROVED", "0");
    await expect(pilotExecutionProfile(client)).rejects.toThrow("Approve");
  });
  it("reserves daily allowances atomically across concurrent calls and internal turns", async () => {
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => reservePilotModelCall(client, 1000, "customer_reply")));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(3);
    expect((await query("select calls,reserved_tokens from private_pilot_usage where client_id=$1", [client])).rows[0]).toMatchObject({ calls: 3, reserved_tokens: "3000" });
    const perform = vi.fn(async () => ({}));
    const { rows: [{ reset_at }] } = await query<{ reset_at: Date }>(
      "select ((now() at time zone 'UTC')::date + 1)::timestamp at time zone 'UTC' as reset_at",
    );
    await expect(withAgentTurn(() => runTurnModelCall("selfserve_source", 10, 10, perform), { clientId: client }))
      .rejects.toMatchObject({ name: "PilotModelAllowanceError", resetAt: reset_at });
    expect(perform).not.toHaveBeenCalled();
    await expect(reservePilotModelCall(other, 1000000, "customer_reply")).resolves.toBeUndefined();
  });
  it("distinguishes a temporarily depleted token allowance from a request too large for any day", async () => {
    await reservePilotModelCall(client, 8500, "customer_reply");
    await expect(reservePilotModelCall(client, 2000, "customer_reply")).rejects.toMatchObject({
      name: "PilotModelAllowanceError", resetAt: expect.any(Date),
    });
    await expect(reservePilotModelCall(client, 11000, "customer_reply")).rejects.toMatchObject({
      name: "PilotModelAllowanceError", resetAt: null,
    });
    expect((await query("select calls,reserved_tokens from private_pilot_usage where client_id=$1", [client])).rows[0])
      .toMatchObject({ calls: 1, reserved_tokens: "8500" });
  });
  it("keeps the customer-reply share of the allowance when owner work is heavy", async () => {
    await configurePrivatePilot(actor, { clientId: client, dailyCallLimit: 10, dailyTokenLimit: 10000 });
    // Owner work may use 40% by default: four calls and 4,000 tokens.
    const owner = await Promise.allSettled(Array.from({ length: 6 }, () => reservePilotModelCall(client, 500, "owner_work")));
    expect(owner.filter(r => r.status === "fulfilled")).toHaveLength(4);
    expect(owner.find(r => r.status === "rejected")).toMatchObject({ reason: { name: "PilotModelAllowanceError",
      resetAt: expect.any(Date), purpose: "owner_work" } });
    // An owner-work turn defaults to the owner share; a customer turn can still run.
    const perform = vi.fn(async () => ({}));
    await expect(withAgentTurn(() => runTurnModelCall("selfserve_source", 10, 10, perform), { clientId: client }))
      .rejects.toMatchObject({ name: "PilotModelAllowanceError", purpose: "owner_work" });
    await withAgentTurn(() => runTurnModelCall("answer", 10, 10, perform), { clientId: client, purpose: "customer_reply" });
    expect(perform).toHaveBeenCalledTimes(1);
    // Customer replies can use the whole remaining daily limit.
    const customer = await Promise.allSettled(Array.from({ length: 8 }, () => reservePilotModelCall(client, 100, "customer_reply")));
    expect(customer.filter(r => r.status === "fulfilled")).toHaveLength(5);
    expect((await query("select calls,reserved_tokens,owner_calls,owner_reserved_tokens from private_pilot_usage where client_id=$1", [client])).rows[0])
      .toMatchObject({ calls: 10, reserved_tokens: "2520", owner_calls: 4, owner_reserved_tokens: "2000" });
    // A single owner request larger than the owner share can never fit.
    await expect(reservePilotModelCall(client, 4500, "owner_work")).rejects.toMatchObject({ resetAt: null, purpose: "owner_work" });
  });
  it("shares the provider account's reported limit across businesses and keeps a reserve for customers", async () => {
    const model = "account-limit-fixture";
    const report = (status: number, headers: Record<string, string>) => recordAccountLimit("groq", model, status, new Headers(headers));
    const attempt = (clientId: string, purpose: "owner_work" | "customer_reply") =>
      withAgentTurn(() => assertAccountCapacity("groq", model), { clientId, purpose });
    try {
      await report(200, { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "20" });
      for (const id of [client, other]) {
        await expect(attempt(id, "owner_work")).rejects.toBeInstanceOf(ProviderAccountReserveError);
        await expect(attempt(id, "customer_reply")).resolves.toBeUndefined();
      }
      await report(429, { "retry-after": "864" });
      for (const id of [client, other])
        await expect(attempt(id, "customer_reply")).rejects.toMatchObject({ name: "ProviderCooldownError" });
      expect((await readAccountLimits()).find(row => row.model === model)).toMatchObject({ limit: 100, remaining: 20, blockedUntil: expect.any(Date) });
      await report(200, { "x-ratelimit-remaining-requests": "60" });
      await expect(attempt(client, "owner_work")).resolves.toBeUndefined();
      await query("update provider_account_limits set remaining_requests=0,observed_at=now()-interval '16 minutes' where model=$1", [model]);
      await expect(attempt(client, "owner_work")).resolves.toBeUndefined();
    } finally { await query("delete from provider_account_limits where model=$1", [model]); }
  });
  it("lets an operator change the allowance of a live workspace but not provision one with active channels", async () => {
    const { encryptedChannelCredentialValues } = await import("@/lib/channels/credentials");
    const encrypted = encryptedChannelCredentialValues({ accessToken: "fixture-only", appSecret: "fixture-only" });
    for (const id of [client, other])
      await query(`insert into channels(id,client_id,kind,name,status,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
        values($1,$2,'instagram','Private fixture','active','{"privatePilot":true}',$3,$4,$5)`,
        [randomUUID(), id, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
    await configurePrivatePilot(actor, { clientId: client, dailyCallLimit: 200, dailyTokenLimit: 150000 });
    expect((await query("select daily_call_limit,daily_token_limit from private_pilot_settings where client_id=$1", [client])).rows[0])
      .toMatchObject({ daily_call_limit: 200, daily_token_limit: "150000" });
    await expect(configurePrivatePilot(actor, { clientId: other, dailyCallLimit: 10, dailyTokenLimit: 10000 }))
      .rejects.toThrow("Pause existing customer channels");
  });
  it("persists paused ingestion and suppresses queued/stale answers after resume without dispatch", async () => {
    await query("insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','Pilot','active')", [channel, client]);
    const inbound = await ingestInboundMessage({ channelId: channel, channelKind: "instagram", externalMessageId: "message", externalThreadId: "customer", customerHandle: "customer", text: "Hours?", raw: {} });
    expect((await query("select metadata from messages where id=$1", [inbound.messageId])).rows[0].metadata.aiPausedAtIngestion).toBe(true);
    await setPilotPaused(actor, client, false);
    const outbound = await enqueueOutboundMessage({ query }, { clientId: client, channelId: channel, conversationId: inbound.conversationId,
      externalThreadId: "customer", body: "Old answer", idempotencyKey: "old-answer", metadata: { purpose: "agent_answer", pilotVersion: "1" } });
    const send = vi.spyOn(dispatch, "sendChannelText");
    expect((await flushOutboundMessage(outbound.id)).status).toBe("skipped"); expect(send).not.toHaveBeenCalled();
    expect((await query("select status from inbound_jobs where id=$1", [inbound.jobId])).rows[0].status).toBe("skipped");
    await expect(setPilotPaused({ ...actor, role: "client", clientId: other }, client, true)).rejects.toThrow("Permission");
  });
  it("retrieves different checked rules for the same enquiry without crossing business boundaries", async () => {
    vi.stubEnv("PRONTO_SELF_SERVE_ENABLED", "1");
    const { initializeSelfServe } = await import("@/lib/self-serve/store");
    const { selfServeKnowledge } = await import("@/lib/self-serve/runtime");
    await expect(assertPilotActivation({ query }, client, { privatePilot: true, connectionState: "connected" })).rejects.toThrow("checked business rules");
    for (const [id, text] of [[client, "Opening hours are 10 am to 6 pm."], [other, "Opening hours are 2 pm to 11 pm."]]) {
      await initializeSelfServe(id, actor.userId);
      const source = (await query<{ id: string }>("insert into selfserve_sources(client_id,type,label,status) values($1,'text','Hours','ready') returning id", [id])).rows[0].id;
      await query("insert into selfserve_rules(client_id,source_id,text,ref,position,checked,evidence) values($1,$2,$3,'Owner approved',0,true,$3)", [id, source, text]);
    }
    const a = await selfServeKnowledge(client, "opening hours", 5), b = await selfServeKnowledge(other, "opening hours", 5);
    expect(a?.map(r => r.content)).toEqual(["Opening hours are 10 am to 6 pm."]);
    expect(b?.map(r => r.content)).toEqual(["Opening hours are 2 pm to 11 pm."]);
    expect(a?.every(r => r.client_id === client)).toBe(true); expect(b?.every(r => r.client_id === other)).toBe(true);
    const { buildClientOffboardingExport } = await import("@/lib/offboarding");
    const exported = await buildClientOffboardingExport(client);
    // The hours rule plus the workspace's four starting handover rules.
    expect(exported.privatePilot?.businessRules).toHaveLength(5);
    expect(JSON.stringify(exported.privatePilot)).toContain("Opening hours are 10 am to 6 pm.");
    expect(JSON.stringify(exported)).not.toContain("Opening hours are 2 pm to 11 pm.");
    expect(JSON.stringify(exported.privatePilot)).not.toContain("transient_file");
    await expect(assertPilotActivation({ query }, client, { privatePilot: true, connectionState: "connected" })).resolves.toBeUndefined();
    await expect(assertPilotActivation({ query }, client, { privatePilot: true, connectionState: "subscription_check_required" })).rejects.toThrow("connection");
  });
  it("processes two private queues without a browser and keeps execution profiles and delivery scoped", async () => {
    const { processInboundJob } = await import("@/lib/channels/inbox-worker");
    const engine = await import("@/lib/agent/engine");
    const { encryptedChannelCredentialValues } = await import("@/lib/channels/credentials");
    const channels = [channel, randomUUID()];
    await configurePrivatePilot(actor, { clientId: other, dailyCallLimit: 3, dailyTokenLimit: 10000 });
    const encrypted = encryptedChannelCredentialValues({ accessToken: "fixture-only", appSecret: "fixture-only" });
    for (const [index, id] of [client, other].entries()) {
      await query(`insert into channels(id,client_id,kind,name,status,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
        values($1,$2,'instagram','Private fixture','active','{"privatePilot":true,"authMode":"unified_login","connectionState":"connected"}',$3,$4,$5)`,
        [channels[index], id, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
      await setPilotPaused(actor, id, false);
    }
    const generation = vi.spyOn(engine, "runAgentForMessage").mockImplementation(async input => {
      expect(aiExecutionProfile()?.privatePilotClientId).toBe(input.clientId);
      await query(`insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,metadata)
        values($1,$2,$3,$4,'agent',$5,$6)`, [input.clientId, input.channelId, input.conversationId, "answer-" + input.customerMessageId,
        "Fixture answer for " + input.clientId, { customerMessageId: input.customerMessageId, generationMode: "real", responseProvider: "fixture", pilotVersion: aiExecutionProfile()?.pilotVersion }]);
      return { action: "answered", responseText: "Fixture answer", reasonCode: "fixture", reasonDetail: "Offline fixture generation", confidence: 1, citedChunks: [] };
    });
    const jobs = await Promise.all([client, other].map((id, index) => ingestInboundMessage({ channelId: channels[index], channelKind: "instagram", externalMessageId: "same-message-id",
      externalThreadId: "same-sender", customerHandle: "same-sender", text: "Hours?", raw: {} })));
    await Promise.all(jobs.map(job => processInboundJob({ jobId: job.jobId })));
    expect(generation).toHaveBeenCalledTimes(2);
    expect(await processInboundJob({ jobId: jobs[0].jobId })).toBeNull();
    const queued = (await query("select id,client_id,channel_id,body from outbound_messages where client_id=any($1::uuid[])", [[client, other]])).rows;
    expect(queued).toHaveLength(2);
    for (const row of queued) expect(row.body).toBe("Fixture answer for " + row.client_id);
    await setPilotPaused(actor, client, true);
    expect((await query("select status from outbound_messages where client_id=$1", [client])).rows[0].status).toBe("suppressed");
    expect((await query("select status from outbound_messages where client_id=$1", [other])).rows[0].status).toBe("pending");
  });
  it("restarts a real worker and delivers a saved decision after an expired lease with no browser", async () => {
    const { encryptedChannelCredentialValues } = await import("@/lib/channels/credentials");
    const encrypted = encryptedChannelCredentialValues({ accessToken: "offline-fixture", appSecret: "offline-fixture", igUserId: "12345" });
    await query(`insert into channels(id,client_id,kind,name,status,external_id,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,'instagram','Restart fixture','active','12345','{"privatePilot":true,"authMode":"unified_login","connectionState":"connected"}',$3,$4,$5)`,
      [channel, client, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
    await setPilotPaused(actor, client, false);
    const inbound = await ingestInboundMessage({ channelId: channel, channelKind: "instagram", externalMessageId: "restart-message", externalThreadId: "67890", customerHandle: "fixture", text: "Hours?", raw: {} });
    await query("update messages set metadata=metadata||jsonb_build_object('providerOccurredAt',now()) where id=$1", [inbound.messageId]);
    await query(`insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,metadata)
      values($1,$2,$3,'saved-decision','agent','Saved offline reply',$4)`, [client, channel, inbound.conversationId,
      { customerMessageId: inbound.messageId, generationMode: "real", responseProvider: "groq", pilotVersion: "2" }]);
    await query("update inbound_jobs set status='processing',attempt_count=1,lease_expires_at=now()-interval '1 minute' where id=$1", [inbound.jobId]);
    async function restart() {
      const child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", "--import", resolve("tests/fixtures/pilot-offline-fetch.mjs"), "scripts/worker.ts"], {
        env: { ...process.env, NODE_ENV: "test", PRONTO_WORKER_OUTBOX_INTERVAL_MS: "1000", PRONTO_SELF_SERVE_ENABLED: "0", PRONTO_CHOPE_LIVE_READS: "0", CHOPE_LIVE_READ_APPROVED: "0", PRONTO_DEMO_ONLY_DELIVERY: "0" }, stdio: ["ignore", "pipe", "pipe"] });
      let logs = ""; child.stdout.on("data", chunk => { logs += String(chunk); }); child.stderr.on("data", chunk => { logs += String(chunk); });
      const exited = once(child, "exit");
      try {
        let sent = false, cycled = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          sent = Boolean((await query("select id from outbound_messages where client_id=$1 and conversation_id=$2 and status='sent'", [client, inbound.conversationId])).rowCount);
          cycled = logs.includes("outbox.retry_batch_completed");
          if (sent && cycled) break;
          if (child.exitCode !== null) throw new Error("Offline worker exited before delivery.");
          await new Promise(done => setTimeout(done, 100));
        }
        expect(sent && cycled, logs + JSON.stringify((await query("select status,last_error from inbound_jobs where id=$1", [inbound.jobId])).rows) + JSON.stringify((await query("select status,last_error from outbound_messages where client_id=$1", [client])).rows)).toBe(true);
      } finally {
        child.kill("SIGTERM");
        const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
        try { await exited; } finally { clearTimeout(timeout); }
      }
    }
    await restart(); await restart();
    expect((await query("select attempt_count from outbound_messages where client_id=$1 and conversation_id=$2", [client, inbound.conversationId])).rows[0].attempt_count).toBe(1);
    expect((await query("select status from inbound_jobs where id=$1", [inbound.jobId])).rows[0].status).toBe("completed");
    expect((await query("select count(*)::int count from outbound_messages where client_id=$1 and conversation_id=$2", [client, inbound.conversationId])).rows[0].count).toBe(1);
  }, 30000);

});
