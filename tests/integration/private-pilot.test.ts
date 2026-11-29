// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { query, getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { configurePrivatePilot, pilotExecutionProfile, reservePilotModelCall, setPilotPaused } from "@/lib/private-pilot";
import { withAiExecutionProfile } from "@/lib/llm/execution-mode";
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
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => reservePilotModelCall(client, 1000)));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(3);
    expect((await query("select calls,reserved_tokens from private_pilot_usage where client_id=$1", [client])).rows[0]).toMatchObject({ calls: 3, reserved_tokens: "3000" });
    const perform = vi.fn(async () => ({}));
    await expect(withAgentTurn(() => runTurnModelCall("selfserve_source", 10, 10, perform), { clientId: client })).rejects.toThrow("allowance");
    expect(perform).not.toHaveBeenCalled();
    await expect(reservePilotModelCall(other, 1000000)).resolves.toBeUndefined();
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
});
