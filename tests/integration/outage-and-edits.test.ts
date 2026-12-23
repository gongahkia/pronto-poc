// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const fakes = vi.hoisted(() => ({ send: vi.fn(async () => ({ providerMessageId: "sent-1" })) }));
vi.mock("@/lib/channels/dispatch", () => ({ sendChannelText: fakes.send }));
import type { SessionUser } from "@/lib/auth";
import * as engine from "@/lib/agent/engine";
import { ProviderCooldownError } from "@/lib/agent/processing-error";
import { encryptedChannelCredentialValues } from "@/lib/channels/credentials";
import { processInboundJob } from "@/lib/channels/inbox-worker";
import { UNSENT_BODY } from "@/lib/channels/inbound-unsend";
import { ingestPilotInstagramPayload } from "@/lib/channels/instagram-pilot-webhook";
import { resumeAfterOutage } from "@/lib/channels/outage-recovery";
import { flushOutboundMessage } from "@/lib/channels/outbox";
import { getPool, query } from "@/lib/db";
import { configurePrivatePilot, setPilotPaused } from "@/lib/private-pilot";
import * as runtime from "@/lib/self-serve/runtime";
import { enterTenantContext } from "@/lib/tenant-context";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("chats after an outage, and edited messages", () => {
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
    await query("insert into agent_configs(client_id,prompt_preamble) values($1,'Answer from approved knowledge')", [client]);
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
  const change = (mid: string, text: string, num_edit: number | string = 1) => ingestPilotInstagramPayload({ object: "instagram",
    entry: [{ id: account, messaging: [{ sender: { id: "customer-1" }, recipient: { id: account }, timestamp: Date.now(), message_edit: { mid, text, num_edit } }] }] });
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

  const down = () => { throw new ProviderCooldownError("groq", 900); };
  /** The AI provider was down for 16 minutes, so m1 went to the owner. */
  const outage = async (text = "Open today?") => {
    await query("update private_pilot_settings set updated_at=now()-interval '1 day' where client_id=$1", [client]);
    const failing = vi.spyOn(engine, "runAgentForMessage").mockImplementation(async () => down());
    await say("m1", text);
    await query("update inbound_jobs set created_at=now()-interval '16 minutes' where client_id=$1", [client]);
    await expect(work()).rejects.toThrow();
    failing.mockRestore();
    await query("update inbound_jobs set updated_at=now()-interval '6 minutes' where client_id=$1", [client]);
    expect(await handovers()).toEqual([{ reason_code: "operational_failure", status: "open" }]);
  };
  const handovers = () => rows("select reason_code,status::text from escalations where client_id=$1 order by created_at,reason_code");
  const resume = () => resumeAfterOutage({ force: true });
  const handOver = (mid: string, status = "open") => query(`insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail,confidence,status)
    select client_id,conversation_id,id,'selfserve_handover','Refunds go to a person.',1,$3::escalation_status from messages where client_id=$1 and external_message_id=$2`, [client, mid, status]);

  describe("after an outage", () => {
    it("leaves a chat with the owner while the business is over its share of the AI account", async () => {
      const quiet = randomUUID(), model = "share-outage-fixture";
      await outage();
      try {
        await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Sample Cafe',$1::text,'fnb','Clear')", [quiet]);
        await query("insert into private_pilot_settings(client_id,daily_call_limit,daily_token_limit,paused) values($1,100,100000,false)", [quiet]);
        await query(`insert into channels(client_id,kind,name,status,settings) values($1,'instagram','Fixture','active','{"privatePilot":true}')`, [quiet]);
        await query("insert into provider_account_limits(provider,model,limit_requests,remaining_requests) values('groq',$1,20,5)", [model]);
        await query("insert into agent_usage_events(client_id,provider,model,operation) select $1,'groq',$2,'generation' from generate_series(1,15)", [client, model]);
        expect(await resume()).toBe(0);
        await query("update provider_account_limits set remaining_requests=15 where model=$1", [model]);
        expect(await resume()).toBe(1);
      } finally {
        await query("delete from provider_account_limits where model=$1", [model]);
        await query("delete from clients where id=$1", [quiet]);
      }
    });
    it("answers what the customer sent during it, in one reply, and closes the handover", async () => {
      await outage(); await say("m2", "Got parking?");
      expect((await work())?.outcome).toBe("skipped");
      const answer = answering();
      expect(await resume()).toBe(1);
      expect((await work())?.outcome).toBe("answered");
      expect(answer.mock.calls.map(([input]) => input.customerMessage)).toEqual(["Open today?\nGot parking?"]);
      expect((await replies()).map((row) => row.body)).toEqual(["Re: Open today?\nGot parking?"]);
      expect(await handovers()).toEqual([{ reason_code: "operational_failure", status: "resolved" }]);
      expect(await rows("select status::text,owner_action_required from conversations where client_id=$1"))
        .toEqual([{ status: "active", owner_action_required: false }]);
      expect(await resume()).toBe(0);
    });

    it("still hands over a refund sent during the outage: the owner's rules run before any answer", async () => {
      await outage("I want a refund");
      const triage = vi.spyOn(runtime, "selfServeTriage").mockResolvedValue({ reasonCode: "selfserve_handover", reasonDetail: "Refunds go to a person." });
      expect(await resume()).toBe(1);
      expect((await work())?.outcome).toBe("escalated");
      expect(triage).toHaveBeenCalledOnce();
      expect(await replies()).toEqual([]);
      // A new open handover, not the closed outage one.
      expect(await handovers()).toEqual([{ reason_code: "operational_failure", status: "resolved" }, { reason_code: "selfserve_handover", status: "open" }]);
      expect(await resume()).toBe(0);
    });

    it("gives the chat back to the owner when the check of the owner's rules fails again", async () => {
      await outage("I want a refund");
      vi.spyOn(runtime, "selfServeTriage").mockImplementation(async () => down());
      expect(await resume()).toBe(1);
      await expect(work()).rejects.toThrow();
      expect(await replies()).toEqual([]);
      expect((await handovers()).filter((row) => row.status === "open")).toEqual([{ reason_code: "operational_failure", status: "open" }]);
      expect(await resume()).toBe(0); // waits longer before each new try
      await query("update messages set metadata=metadata||'{\"outageResumes\":3}' where client_id=$1", [client]);
      await query("update inbound_jobs set updated_at=now()-interval '2 hours' where client_id=$1", [client]);
      expect(await resume()).toBe(0);
    });

    it("never answers a chat handed over before the outage", async () => {
      const answer = answering();
      await say("m0", "I want a refund"); await handOver("m0");
      await query("update conversations set status='escalated',ai_should_respond=false where client_id=$1", [client]);
      await say("m1", "Hello?");
      expect((await work())?.outcome).toBe("escalated"); expect((await work())?.outcome).toBe("skipped");
      expect(await resume()).toBe(0);
      expect(answer).not.toHaveBeenCalled(); expect(await replies()).toEqual([]);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["another handover is open", () => handOver("m1")],
      ["another handover is claimed", () => handOver("m1", "claimed")],
      ["someone claimed this one", () => query("update escalations set status='claimed' where client_id=$1", [client])],
      ["the owner has replied", () => query(`insert into messages(conversation_id,client_id,channel_id,external_message_id,sender_role,body)
        select conversation_id,client_id,channel_id,'owner-1','operator','Hi, we are open.' from messages where client_id=$1`, [client])],
      ["replies were paused since", async () => { await setPilotPaused(operator, client, true); await setPilotPaused(operator, client, false); }],
      ["the message is too old", () => query("update messages set metadata=metadata||jsonb_build_object('providerOccurredAt',now()-interval '3 hours') where client_id=$1", [client])],
      ["it failed for another reason", () => query("update inbound_jobs set failure_code='configuration' where client_id=$1", [client])],
      ["the provider is still cooling down", () => query(`insert into provider_cooldowns(client_id,provider,failure_code,retry_after)
        values($1,'groq','rate_limited',now()+interval '10 minutes')`, [client])],
      ["it is switched off", async () => { vi.stubEnv("PRONTO_OUTAGE_RESUME_MINUTES", "0"); }],
    ])("leaves the chat with the owner when %s", async (_name, arrange) => {
      await outage(); await arrange();
      expect(await resume()).toBe(0);
      expect(await work()).toBeNull();
      expect(await replies()).toEqual([]);
    });

    it("stops if someone claims the handover just before the retry", async () => {
      await outage(); const answer = answering();
      expect(await resume()).toBe(1);
      await query("update escalations set status='claimed' where client_id=$1", [client]);
      expect((await work())?.outcome).toBe("skipped");
      expect(answer).not.toHaveBeenCalled();
    });
  });

  describe("when a customer edits a message", () => {
    it("answers the new text", async () => {
      const answer = answering();
      await say("m1", "Table for 4?"); await change("m1", "Table for 6?", "1");
      await work();
      expect(answer.mock.calls.map(([input]) => input.customerMessage)).toEqual(["Table for 6?"]);
      expect(JSON.stringify(await stored("m1"))).not.toContain("for 4");
    });

    it("rewrites a waiting reply, and ignores repeated or older edits", async () => {
      answering();
      await say("m1", "Table for 4?"); await work();
      await change("m1", "Table for 6?", 2);
      expect(await replies()).toEqual([]);
      await work();
      expect((await replies()).map((row) => row.body)).toEqual(["Re: Table for 6?"]);
      await change("m1", "Table for 6?", 2); await change("m1", "Table for 5?", 1);
      expect((await replies()).map((row) => row.body)).toEqual(["Re: Table for 6?"]);
      expect((await flushOutboundMessage((await replies())[0].id)).status).toBe("sent");
    });

    it("drops a reply when the message is edited while it is being written", async () => {
      answering(() => change("m1", "Table for 6?"));
      await say("m1", "Table for 4?");
      await expect(work()).rejects.toThrow("edited");
      expect(await replies()).toEqual([]);
      await query("update inbound_jobs set available_at=now() where client_id=$1", [client]);
      await work();
      expect((await replies()).map((row) => row.body)).toEqual(["Re: Table for 6?"]);
    });

    it("keeps a reply already sent and a handover, and never restores an unsent message", async () => {
      answering();
      await say("m1", "Table for 4?"); await work();
      await query("update outbound_messages set status='sent' where client_id=$1", [client]);
      await change("m1", "Table for 6?"); await change("unknown", "Hello?");
      expect(await work()).toBeNull();
      expect((await replies()).map((row) => row.body)).toEqual(["Re: Table for 4?"]);
      await handOver("m1"); await change("m1", "Never mind", 2);
      expect(await handovers()).toEqual([{ reason_code: "selfserve_handover", status: "open" }]);
      await say("m2", "Oops"); await deliver("customer-1", { mid: "m2", is_deleted: true }); await change("m2", "Oops again");
      expect((await stored("m2")).body).toBe(UNSENT_BODY);
    });

    it("still sends a private picture to a person after its caption is edited", async () => {
      await say("m1", "Paid"); await query("update messages set metadata=metadata||'{\"unsupportedMediaType\":\"private_document\"}' where client_id=$1", [client]);
      await change("m1", "Paid, see you");
      expect((await stored("m1")).metadata.unsupportedMediaType).toBe("private_document");
      expect((await work())?.outcome).toBe("escalated");
    });
  });
});
