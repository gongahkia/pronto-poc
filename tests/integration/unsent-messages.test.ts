// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const fakes = vi.hoisted(() => ({ send: vi.fn(async () => ({ providerMessageId: "sent-1" })) }));
vi.mock("@/lib/channels/dispatch", () => ({ sendChannelText: fakes.send }));
import type { SessionUser } from "@/lib/auth";
import * as engine from "@/lib/agent/engine";
import { loadConversationContext } from "@/lib/agent/conversation-context";
import { encryptedChannelCredentialValues } from "@/lib/channels/credentials";
import { processInboundJob } from "@/lib/channels/inbox-worker";
import { UNSENT_BODY } from "@/lib/channels/inbound-unsend";
import { ingestPilotInstagramPayload } from "@/lib/channels/instagram-pilot-webhook";
import { flushOutboundMessage } from "@/lib/channels/outbox";
import { getPool, query } from "@/lib/db";
import { configurePrivatePilot, setPilotPaused } from "@/lib/private-pilot";
import { enterTenantContext } from "@/lib/tenant-context";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("messages a customer unsends", () => {
  let client: string, channel: string, account: string, operator: SessionUser;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null }); fakes.send.mockClear();
    for (const [key, value] of Object.entries({ PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_PILOT_META_ENABLED: "1",
      PRONTO_CUSTOMER_DEMO_ENABLED: "0", PRONTO_PILOT_INFERENCE_APPROVED: "1", GROQ_API_KEY: "fixture-only", PRONTO_SELF_SERVE_ENABLED: "1",
      PRONTO_DEPLOYMENT_PROFILE: "standard", PRONTO_IMAGE_READING: "0", PRONTO_INBOUND_DEBOUNCE_SECONDS: "0",
      META_APP_ID: "1234", META_APP_SECRET: "fixture-app-secret-never-live", META_INSTAGRAM_CONFIG_ID: "5678",
      META_WEBHOOK_VERIFY_TOKEN: "fixture-webhook-token-over-32-characters" })) vi.stubEnv(key, value);
    client = randomUUID(); channel = randomUUID(); account = String(Date.now()) + String(Math.floor(Math.random() * 1e6));
    await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Sample Bistro',$1::text,'fnb','Clear')", [client]);
    const userId = randomUUID(), email = `${userId}@fixture.invalid`;
    await query("insert into users(id,email,name,role,password_hash) values($1,$2,'Fixture','operator','!')", [userId, email]);
    operator = { userId, role: "operator", clientId: null, email, name: "Fixture" };
    await configurePrivatePilot(operator, { clientId: client, dailyCallLimit: 100, dailyTokenLimit: 100000 });
    const sealed = encryptedChannelCredentialValues({ accessToken: "fixture-only", appSecret: "fixture-only" });
    await query(`insert into channels(id,client_id,kind,name,external_id,status,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,'instagram','Fixture',$6,'active','{"privatePilot":true,"authMode":"unified_login","connectionState":"connected","metaAppId":"1234"}',$3,$4,$5)`,
      [channel, client, sealed.encryptedCredentials, sealed.nonce, sealed.tag, account]);
    await query("insert into selfserve_settings(client_id,enabled) values($1,true)", [client]);
    await setPilotPaused(operator, client, false);
  });
  afterEach(async () => {
    vi.restoreAllMocks(); enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=$1", [client]);
    await query("delete from users where id=$1", [operator.userId]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });

  const deliver = (sender: string, message: Record<string, unknown>) => ingestPilotInstagramPayload({ object: "instagram",
    entry: [{ id: account, messaging: [{ sender: { id: sender }, recipient: { id: account }, timestamp: Date.now(), message }] }] });
  const say = (mid: string, text: string) => deliver("customer-1", { mid, text });
  const unsend = (mid: string, sender = "customer-1") => deliver(sender, { mid, is_deleted: true });
  const work = () => processInboundJob({ clientId: client });
  const rows = async (sql: string) => (await query(sql, [client])).rows;
  const replies = () => rows("select id,body,status from outbound_messages where client_id=$1 order by created_at");
  const stored = async (mid: string) => (await query<{ id: string; body: string; metadata: Record<string, unknown> }>(
    "select id,body,metadata from messages where client_id=$1 and external_message_id=$2", [client, mid])).rows[0];
  /** Stands in for the model: saves an answer that repeats what it was asked. */
  const answering = (during?: () => Promise<unknown>) => {
    let hook = during;
    return vi.spyOn(engine, "runAgentForMessage").mockImplementation(async (input) => {
      const run = hook; hook = undefined; await run?.();
      await query(`insert into messages(conversation_id,client_id,channel_id,external_message_id,sender_role,body,metadata)
        values($1,$2,$3,$4,'agent',$5,jsonb_build_object('customerMessageId',$6::text,'reasonCode','answered',
          'pilotVersion',(select version from private_pilot_settings where client_id=$2),'selfServeVersion',(select version from selfserve_settings where client_id=$2)))`,
        [input.conversationId, client, channel, `agent-${input.customerMessageId}`, `Re: ${input.customerMessage}`, input.customerMessageId]);
      return { action: "answered" } as Awaited<ReturnType<typeof engine.runAgentForMessage>>;
    });
  };

  it("deletes the text and never answers it, even if Instagram repeats the original", async () => {
    const answer = answering();
    await say("m1", "Table for 6 tonight?"); await unsend("m1"); await say("m1", "Table for 6 tonight?"); await unsend("m1");
    const message = await stored("m1");
    expect(message.body).toBe(UNSENT_BODY);
    expect(JSON.stringify(message)).not.toContain("tonight");
    expect((await work())?.outcome).toBe("skipped");
    expect(answer).not.toHaveBeenCalled();
    expect(await replies()).toEqual([]);
    expect(await rows("select 1 from escalations where client_id=$1")).toEqual([]);
  });

  it("answers only what the customer kept, and leaves the rest out of later context", async () => {
    const answer = answering();
    await say("m1", "Table tonight?"); await say("m2", "Got parking?"); await unsend("m1");
    await work(); await work();
    expect(answer.mock.calls.map(([input]) => input.customerMessage)).toEqual(["Got parking?"]);
    const kept = await stored("m2");
    const conversationId = (await rows("select id from conversations where client_id=$1"))[0].id;
    expect((await loadConversationContext({ clientId: client, conversationId, customerMessageId: kept.id, includeCurrent: true }))
      .map((row) => row.body)).not.toContain(UNSENT_BODY);
  });

  it("cancels a waiting reply and answers the kept message again", async () => {
    answering();
    await say("m1", "Table tonight?"); await say("m2", "Got parking?"); await work();
    expect((await replies())[0].body).toBe("Re: Table tonight?\nGot parking?");
    await unsend("m1");
    expect(await replies()).toEqual([]);
    expect(await rows("select 1 from messages where client_id=$1 and sender_role='agent'")).toEqual([]);
    expect((await work())?.outcome).toBe("answered");
    expect((await replies()).map((row) => row.body)).toEqual(["Re: Got parking?"]);
  });

  it("drops a reply when the message is unsent while it is being written", async () => {
    answering(() => unsend("m1"));
    await say("m1", "Table tonight?"); await say("m2", "Got parking?");
    await expect(work()).rejects.toThrow("unsent");
    expect(await replies()).toEqual([]);
    await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
    expect((await work())?.outcome).toBe("answered");
    expect((await replies()).map((row) => row.body)).toEqual(["Re: Got parking?"]);
  });

  it("checks once more just before sending", async () => {
    answering();
    await say("m1", "Table tonight?"); await work();
    // As if the unsend arrived after the reply was picked up for delivery.
    await query("update messages set metadata=metadata||'{\"unsentAt\":\"now\"}' where client_id=$1 and external_message_id='m1'", [client]);
    await flushOutboundMessage((await replies())[0].id, { clientId: client });
    expect(fakes.send).not.toHaveBeenCalled();
    expect(await replies()).toEqual([]);
  });

  it("sends a normal reply, and keeps it when the message is unsent later", async () => {
    answering();
    await say("m1", "Table tonight?"); await work();
    expect(await flushOutboundMessage((await replies())[0].id, { clientId: client })).toMatchObject({ status: "sent" });
    await unsend("m1");
    expect((await replies()).map((row) => row.status)).toEqual(["sent"]);
    expect((await stored("m1")).body).toBe(UNSENT_BODY);
  });

  it("keeps an open handover, and ignores other people's and unknown messages", async () => {
    await say("m1", "I want a refund");
    const message = await stored("m1");
    await query(`insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail)
      select client_id,conversation_id,id,'refund','Refund' from messages where client_id=$1 and id=$2`, [client, message.id]);
    await unsend("m1", "customer-2"); await unsend("never-seen");
    expect((await stored("m1")).body).toBe("I want a refund");
    await unsend("m1");
    expect(await rows("select status::text from escalations where client_id=$1")).toEqual([{ status: "open" }]);
  });
});
