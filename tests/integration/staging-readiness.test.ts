// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth";
import { getChatRetention, setChatRetention } from "@/lib/chat-retention";
import { encryptedChannelCredentialValues } from "@/lib/channels/credentials";
import { ingestInboundMessage } from "@/lib/channels/inbox";
import { processInboundJob } from "@/lib/channels/inbox-worker";
import { readInboundMedia, type ImageReading } from "@/lib/channels/inbound-media";
import * as engine from "@/lib/agent/engine";
import { getPool, query } from "@/lib/db";
import { ProviderCooldownError } from "@/lib/agent/processing-error";
import { configurePrivatePilot, setPilotPaused } from "@/lib/private-pilot";
import { runRetentionSweep } from "@/lib/privacy-erase";
import { enterTenantContext } from "@/lib/tenant-context";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("ready for real customers", () => {
  let client: string, channel: string, operator: SessionUser, owner: SessionUser;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    for (const [key, value] of Object.entries({ PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_CUSTOMER_DEMO_ENABLED: "0",
      PRONTO_PILOT_INFERENCE_APPROVED: "1", GROQ_API_KEY: "fixture-only", PRONTO_SELF_SERVE_ENABLED: "1",
      PRONTO_DEPLOYMENT_PROFILE: "standard", PRONTO_IMAGE_READING: "0", PRONTO_RETENTION_DAYS: "" })) vi.stubEnv(key, value);
    client = randomUUID(); channel = randomUUID();
    await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Sample Bistro',$1::text,'fnb','Clear')", [client]);
    const person = async (role: "operator" | "client", clientId: string | null): Promise<SessionUser> => {
      const userId = randomUUID(), email = `${userId}@fixture.invalid`;
      await query("insert into users(id,email,name,role,password_hash,client_id) values($1,$2,'Fixture',$3,'!',$4)", [userId, email, role, clientId]);
      return { userId, role, clientId, email, name: "Fixture" };
    };
    operator = await person("operator", null); owner = await person("client", client);
    await configurePrivatePilot(operator, { clientId: client, dailyCallLimit: 100, dailyTokenLimit: 100000 });
    const sealed = encryptedChannelCredentialValues({ accessToken: "fixture-only", appSecret: "fixture-only" });
    await query(`insert into channels(id,client_id,kind,name,status,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,'instagram','Fixture','active','{"privatePilot":true,"authMode":"unified_login","connectionState":"connected"}',$3,$4,$5)`,
      [channel, client, sealed.encryptedCredentials, sealed.nonce, sealed.tag]);
    await query("insert into selfserve_settings(client_id,enabled) values($1,true)", [client]);
    await setPilotPaused(operator, client, false);
  });
  afterEach(async () => {
    vi.restoreAllMocks(); enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=$1", [client]);
    await query("delete from users where id=any($1::uuid[])", [[operator.userId, owner.userId]]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });

  const photo = (id: string, text?: string) => ingestInboundMessage({ channelId: channel, channelKind: "instagram", externalMessageId: id,
    externalThreadId: "customer-1", customerHandle: "customer-1", text: text ?? "[Unsupported Instagram image message]",
    ...(text ? {} : { unsupportedMediaType: "image" }),
    raw: { message: { attachments: [{ type: "image", payload: { url: `https://lookaside.fbsbx.com/${id}` } }] } } });
  const job = async (id: string) => (await query<{ id: string; client_id: string; conversation_id: string; sequence: string }>(
    "select id,client_id,conversation_id,sequence from inbound_jobs where id=$1 and client_id=$2", [id, client])).rows[0];
  const message = async (id: string) => (await query<{ body: string; metadata: Record<string, unknown> }>(
    "select body,metadata from messages where id=$1 and client_id=$2", [id, client])).rows[0];
  const reader = (reading: Partial<ImageReading> = {}, bytes: Buffer | null = Buffer.from("x")) => ({
    download: vi.fn(async () => bytes), shrink: vi.fn(async () => "small"),
    describe: vi.fn(async (_client: string, images: string[]) => images.map(() => ({ description: "A bowl of laksa.", visible_text: "", private_document: false, ...reading }))) });

  it("reads a photo and the follow-up photo once, and answers both in one turn", async () => {
    const first = await photo("p1"), second = await photo("p2", "this one also got?");
    const read = reader();
    expect(await readInboundMedia(await job(first.jobId), read)).toBe(2);
    expect(await readInboundMedia(await job(first.jobId), read)).toBe(0);
    expect(read.describe).toHaveBeenCalledTimes(2);
    expect((await message(second.messageId)).body).toBe("this one also got?\n[Customer photo: A bowl of laksa.]");
    const answer = vi.spyOn(engine, "runAgentForMessage").mockRejectedValue(new Error("stop here"));
    await processInboundJob({ clientId: client }).catch(() => null);
    expect(answer.mock.calls[0][0].customerMessage).toBe("[Customer photo: A bowl of laksa.]\nthis one also got?\n[Customer photo: A bowl of laksa.]");
  });

  it("gives payment and identity pictures, and ones it can't open, to the owner", async () => {
    const paid = await photo("p3", "paid already");
    await readInboundMedia(await job(paid.jobId), reader({ private_document: true }));
    expect((await message(paid.messageId)).metadata.unsupportedMediaType).toBe("private_document");
    await query("update inbound_jobs set status='completed' where id=$1 and client_id=$2", [paid.jobId, client]);
    const gone = await photo("p4");
    await readInboundMedia(await job(gone.jobId), reader({}, null));
    expect((await message(gone.messageId)).metadata.unsupportedMediaType).toBe("image");
  });

  it("sends the customer nothing during an outage and flags the owner", async () => {
    const sent = await ingestInboundMessage({ channelId: channel, channelKind: "instagram", externalMessageId: "o1",
      externalThreadId: "customer-1", customerHandle: "customer-1", text: "Open today?", raw: {} });
    vi.spyOn(engine, "runAgentForMessage").mockRejectedValue(new ProviderCooldownError("groq", 900));
    await query("update inbound_jobs set created_at=now()-interval '16 minutes' where id=$1 and client_id=$2", [sent.jobId, client]);
    await processInboundJob({ clientId: client }).catch(() => null);
    expect((await query("select status::text from inbound_jobs where id=$1 and client_id=$2", [sent.jobId, client])).rows).toEqual([{ status: "dead" }]);
    expect((await query("select 1 from outbound_messages where client_id=$1", [client])).rowCount).toBe(0);
    expect((await query("select reason_code,status::text from escalations where client_id=$1", [client])).rows)
      .toEqual([{ reason_code: "operational_failure", status: "open" }]);
    expect((await query("select owner_action_required from conversations where client_id=$1", [client])).rows).toEqual([{ owner_action_required: true }]);
  });

  it("lets a permitted owner choose the period until Pronto locks it", async () => {
    expect(await getChatRetention(client)).toMatchObject({ days: 180, usesDefault: true, lockedByPronto: false });
    await expect(setChatRetention(owner, client, { days: 90 })).rejects.toMatchObject({ status: 403 });
    await query("insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'escalation.policy.manage',$3)",
      [client, owner.userId, operator.userId]);
    expect(await setChatRetention(owner, client, { days: 90 })).toMatchObject({ days: 90, usesDefault: false });
    await expect(setChatRetention(owner, client, { days: 5 })).rejects.toMatchObject({ status: 400 });
    await expect(setChatRetention(owner, client, { days: 90, locked: true })).rejects.toMatchObject({ status: 403 });
    await expect(setChatRetention(owner, randomUUID(), { days: 90 })).rejects.toMatchObject({ status: 403 });
    expect(await setChatRetention(operator, client, { days: 365, locked: true })).toMatchObject({ days: 365, lockedByPronto: true });
    await expect(setChatRetention(owner, client, { days: 30 })).rejects.toMatchObject({ status: 403 });
    expect((await query("select 1 from audit_logs where client_id=$1 and action='chat_retention.changed'", [client])).rowCount).toBe(2);
  });

  it("deletes by each business's own period, a day after it changes", async () => {
    // Everyone else keeps ten years, so other fixtures in this database are left alone.
    vi.stubEnv("PRONTO_RETENTION_DAYS", "3650");
    await query(`insert into conversations(client_id,channel_id,external_thread_id,customer_handle,last_message_at,created_at)
      values($1,$2,'old','old',now()-interval '60 days',now()-interval '60 days'),($1,$2,'new','new',now(),now())`, [client, channel]);
    const left = async () => (await query<{ external_thread_id: string }>("select external_thread_id from conversations where client_id=$1 order by 1", [client]))
      .rows.map((row) => row.external_thread_id);
    await setChatRetention(operator, client, { days: 30 });
    await runRetentionSweep({ intervalMs: 0 });
    expect(await left()).toEqual(["new", "old"]);
    await query("update chat_retention_settings set updated_at=now()-interval '25 hours' where client_id=$1", [client]);
    await runRetentionSweep({ intervalMs: 0 });
    expect(await left()).toEqual(["new"]);
  });
});
