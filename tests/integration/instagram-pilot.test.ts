// @vitest-environment node
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { query, getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { configurePrivatePilot, setPilotPaused } from "@/lib/private-pilot";
import { activateCustomerChannel } from "@/lib/channel-activation";
import { approveConfiguration, recordChannelActivationEvidence } from "@/lib/managed-approvals";
import { sendChannelText } from "@/lib/channels/dispatch";
import { startPilotInstagram, completePilotInstagram, disconnectPilotInstagram, recheckPilotSubscription, expirePilotConnections, pilotInstagramPhoto, pilotConnectionNotice } from "@/lib/channels/instagram-pilot";
import { decryptChannelCredentials } from "@/lib/channels/credentials";
import { ingestPilotInstagramPayload } from "@/lib/channels/instagram-pilot-webhook";
import { POST as webhookPost } from "@/app/api/webhooks/instagram/route";
import { POST as deauthorizePost } from "@/app/api/webhooks/meta/deauthorize/route";
import { POST as dataDeletionPost } from "@/app/api/webhooks/meta/data-deletion/route";
import { hashMetaUserId, metaDataDeletionStatus } from "@/lib/channels/meta-deauthorization";
import { recordOutboundHealth } from "@/lib/channels/health";
import { ProviderSendError } from "@/lib/channels/provider-error";
import type { SessionUser } from "@/lib/auth";
import type { Channel } from "@/lib/types";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("private Unified Login and multi-business delivery", () => {
  let clients: string[], owners: SessionUser[], operator: SessionUser, account: string, subscribed: boolean, failSubscription: boolean;
  const fetchFn = vi.fn<typeof fetch>();
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    for (const [key, value] of Object.entries({ PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_PILOT_META_ENABLED: "1",
      PRONTO_CUSTOMER_DEMO_ENABLED: "0", META_APP_ID: "1234", META_APP_SECRET: "fixture-app-secret-never-live",
      META_INSTAGRAM_CONFIG_ID: "5678", META_WEBHOOK_VERIFY_TOKEN: "fixture-webhook-token-over-32-characters" })) vi.stubEnv(key, value);
    clients = [randomUUID(), randomUUID()]; owners = []; account = "111"; subscribed = false; failSubscription = false;
    for (const client of clients) {
      await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$1::text,$1::text,'fnb','Clear')", [client]);
      const user = randomUUID();
      await query("insert into users(id,client_id,email,name,role,password_hash) values($1::uuid,$2,$1::text||'@fixture.invalid','Owner','client','!')", [user, client]);
      await query("insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'channel.activate',$2)", [client, user]);
      owners.push({ userId: user, clientId: client, role: "client", name: "Owner", email: user + "@fixture.invalid" });
    }
    const id = randomUUID();
    await query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@fixture.invalid','Operator','operator','!')", [id]);
    operator = { userId: id, clientId: null, role: "operator", name: "Operator", email: id + "@fixture.invalid" };
    for (const clientId of clients) await configurePrivatePilot(operator, { clientId, dailyCallLimit: 100, dailyTokenLimit: 100000 });
    fetchFn.mockReset(); fetchFn.mockImplementation(async (input, init) => {
      const url = new URL(String(input)); let body: unknown;
      if (url.pathname.endsWith("oauth/access_token")) body = { access_token: "fixture-access-token" };
      else if (url.pathname.endsWith("debug_token")) body = { data: { is_valid: true, app_id: "1234", user_id: "880", scopes: ["instagram_basic", "instagram_manage_messages"], expires_at: 0 } };
      else if (url.pathname.endsWith("/me")) body = { id: "881", client_business_id: "990" };
      else if (url.pathname.endsWith("assigned_instagram_accounts")) body = { data: [{ id: account, username: "business" + account }] };
      else if (url.pathname.endsWith("subscribed_apps")) {
        if (failSubscription) return new Response("{}", { status: 503 });
        if (init?.method === "POST") { subscribed = true; body = { success: true }; }
        else body = { data: [{ id: "1234", subscribed_fields: subscribed ? ["messages", "messaging_seen"] : ["messaging_seen"] }] };
      } else throw new Error("Unexpected fixture request.");
      return Response.json(body);
    });
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=any($1::uuid[])", [clients]);
    await query("delete from users where id=$1", [operator.userId]); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  });
  afterAll(async () => { await getPool().end(); });
  async function connect(index = 0) {
    const started = await startPilotInstagram(owners[index]);
    const state = new URL(started.url).searchParams.get("state")!;
    await completePilotInstagram(owners[index], { state, nonce: started.nonce, code: "fixture-code" }, fetchFn);
    return { started, state, channel: (await query<Channel>("select * from channels where client_id=$1", [clients[index]])).rows[0] };
  }
  const entry = (id: string, messageId = "same-provider-id", senderId = "222") => ({ id, messaging: [{ sender: { id: senderId }, recipient: { id }, timestamp: Date.now(), message: { mid: messageId, text: "Hours?" } }] });
  it("binds owner/session state, stores encrypted credentials and leaves replies off", async () => {
    const { started, state, channel } = await connect();
    expect(new URL(started.url).searchParams.get("config_id")).toBe("5678");
    expect(channel.status).toBe("draft"); expect(channel.settings.connectionState).toBe("connected");
    expect(channel.credentials).toEqual({}); expect(JSON.stringify(channel)).not.toContain("fixture-access-token");
    expect(decryptChannelCredentials(channel).credentials.businessId).toBe("990");
    // The app-wide Meta secret stays in the environment; the token is bound to this channel.
    expect(decryptChannelCredentials(channel).credentials).not.toHaveProperty("appSecret");
    expect(channel.encrypted_credentials).toMatch(/^pcv2:[0-9a-f]{16}:b:/);
    expect(() => decryptChannelCredentials({ ...channel, id: randomUUID() })).toThrow();
    expect(channel.settings).toMatchObject({ metaSystemUserId: "880", metaUserIds: ["880", "881"] });
    expect((await query("select paused from private_pilot_settings where client_id=$1", [clients[0]])).rows[0].paused).toBe(true);
    await expect(completePilotInstagram(owners[0], { state, nonce: started.nonce, code: "replay" }, fetchFn)).rejects.toThrow("already used");
    await expect(completePilotInstagram(owners[1], { state, nonce: started.nonce, code: "cross-tenant" }, fetchFn)).rejects.toThrow("mismatch");
    const form = fetchFn.mock.calls.find(([url, init]) => String(url).endsWith("subscribed_apps") && init?.method === "POST")?.[1]?.body;
    expect(String(form)).toContain("messaging_seen%2Cmessages");
  });
  it("does not overwrite a disconnected attempt or connect an account already belonging to another business", async () => {
    const started = await startPilotInstagram(owners[0]);
    const channel = (await query<Channel>("select * from channels where client_id=$1", [clients[0]])).rows[0];
    await disconnectPilotInstagram(owners[0], channel.id);
    await expect(completePilotInstagram(owners[0], { state: new URL(started.url).searchParams.get("state")!, nonce: started.nonce, code: "late" }, fetchFn)).rejects.toThrow("already used");
    await connect();
    await expect(connect(1)).rejects.toThrow();
    expect((await query("select external_id from channels where client_id=$1", [clients[1]])).rows[0].external_id).toBeNull();
  });
  it("loads an avatar with the connected account credentials and validates the returned identity", async () => {
    const { channel } = await connect();
    const photoUrl = "https://scontent.cdninstagram.com/business.jpg";
    const graph = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: "111", profile_picture_url: photoUrl }))
      .mockResolvedValueOnce(Response.json({ id: "222", profile_picture_url: photoUrl }));
    vi.stubGlobal("fetch", graph);

    await expect(pilotInstagramPhoto(channel, "1234")).resolves.toBe(photoUrl);
    const [url, init] = graph.mock.calls[0];
    expect(String(url)).toMatch(/graph\.facebook\.com\/v[\d.]+\/111\?fields=id%2Cprofile_picture_url$/);
    expect(init?.headers).toEqual({ Authorization: "Bearer fixture-access-token" });
    await expect(pilotInstagramPhoto(channel, "1234")).resolves.toBeUndefined();
    await expect(pilotInstagramPhoto(channel, "2222")).resolves.toBeUndefined();
    expect(graph).toHaveBeenCalledTimes(2);
  });
  it("saves subscription failure visibly and supports an explicit read-back check", async () => {
    failSubscription = true; const { channel } = await connect();
    expect(channel.settings.connectionState).toBe("subscription_check_required"); expect(channel.status).toBe("draft");
    failSubscription = false;
    await recheckPilotSubscription(owners[0], channel.id, fetchFn);
    expect((await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[0], channel.id])).rows[0].settings.connectionState).toBe("connected");
  });
  it("routes signed batches to two businesses and deduplicates retries per channel", async () => {
    const first = (await connect()).channel; account = "333"; const second = (await connect(1)).channel;
    await query("update channels set status='active' where client_id=any($1::uuid[])", [clients]);
    const payload = { object: "instagram", entry: [entry("111"), entry("333"), entry("999")] };
    const raw = JSON.stringify(payload), signature = "sha256=" + createHmac("sha256", process.env.META_APP_SECRET!).update(raw).digest("hex");
    expect((await webhookPost(new Request("http://localhost:3000/api/webhooks/instagram", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=bad" } }))).status).toBe(401);
    const response = await webhookPost(new Request("http://localhost:3000/api/webhooks/instagram", { method: "POST", body: raw, headers: { "x-hub-signature-256": signature } }));
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ accepted: 2 });
    expect(await ingestPilotInstagramPayload(payload)).toMatchObject({ accepted: 2, duplicates: 2 });
    const rows = (await query("select client_id,channel_id from messages where client_id=any($1::uuid[])", [clients])).rows;
    expect(rows).toHaveLength(2); expect(rows).toContainEqual({ client_id: clients[0], channel_id: first.id }); expect(rows).toContainEqual({ client_id: clients[1], channel_id: second.id });
  });
  it("drops DMs for a connected draft that never started replies", async () => {
    await connect();
    expect((await ingestPilotInstagramPayload({ object: "instagram", entry: [entry("111")] })).accepted).toBe(0);
    expect((await query("select id from messages where client_id=$1", [clients[0]])).rowCount).toBe(0);
  });
  it("disconnect erases saved secrets, rejects cross-tenant access and stores later DMs without replying", async () => {
    const { channel } = await connect();
    await expect(disconnectPilotInstagram(owners[1], channel.id)).rejects.toThrow();
    await disconnectPilotInstagram(owners[0], channel.id);
    expect((await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[0], channel.id])).rows[0]).toMatchObject({ status: "disabled", encrypted_credentials: null });
    const send = vi.fn<typeof fetch>(); vi.stubGlobal("fetch", send);
    expect(await ingestPilotInstagramPayload({ object: "instagram", entry: [entry("111")] })).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(await ingestPilotInstagramPayload({ object: "instagram", entry: [entry("111")] })).toMatchObject({ accepted: 0, duplicates: 1 });
    const stored = (await query("select m.body,m.metadata,c.owner_action_required from messages m join conversations c on c.id=m.conversation_id where m.client_id=$1", [clients[0]])).rows;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ body: "Hours?", owner_action_required: true,
      metadata: { receivedWhileDisconnected: true, aiPausedAtIngestion: true, connectionState: "disconnected" } });
    expect((await query("select id from inbound_jobs where client_id=$1", [clients[0]])).rowCount).toBe(0);
    expect((await query("select id from outbound_messages where client_id=$1", [clients[0]])).rowCount).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await pilotConnectionNotice(clients[0])).toContain("Instagram is disconnected");
    expect(await pilotConnectionNotice(clients[1])).toBeNull();
  });
  it("records an expiry warning before the token or data access lapses without changing the channel revision", async () => {
    const { channel } = await connect();
    await query("update channels set status='active' where client_id=$1 and id=$2", [clients[0], channel.id]);
    const before = (await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[0], channel.id])).rows[0];
    const { encryptedChannelCredentialValues } = await import("@/lib/channels/credentials");
    const credentials = decryptChannelCredentials(before).credentials;
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString(), later = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const save = async (values: Record<string, unknown>) => {
      const encrypted = encryptedChannelCredentialValues({ ...credentials, ...values });
      await query("update channels set encrypted_credentials=$3,credentials_encryption_nonce=$4,credentials_encryption_tag=$5 where client_id=$1 and id=$2",
        [clients[0], channel.id, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
    };
    const current = async () => (await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[0], channel.id])).rows[0];
    await save({ tokenExpiresAt: later, dataAccessExpiresAt: soon });
    await expirePilotConnections();
    expect((await current()).settings.connectionWarning).toMatchObject({ kind: "data_access", expiresAt: soon });
    expect((await current()).status).toBe("active");
    expect((await current()).updated_at).toEqual(before.updated_at);
    expect(await pilotConnectionNotice(clients[0])).toContain("expires on");
    await expirePilotConnections();
    expect((await query("select id from audit_logs where client_id=$1 and action='instagram.expiry_warning'", [clients[0]])).rowCount).toBe(1);
    await save({ tokenExpiresAt: later, dataAccessExpiresAt: later });
    await expirePilotConnections();
    expect((await current()).settings.connectionWarning).toBeUndefined();
    expect(await pilotConnectionNotice(clients[0])).toBeNull();
  });
  it("lets one verified staging tester use the normal message flow before delivery evidence exists", async () => {
    vi.stubEnv("PRONTO_PILOT_INFERENCE_APPROVED", "1");
    const { channel } = await connect();
    const clientId = clients[0];
    if (!channel.updated_at) throw new Error("Expected a saved channel revision.");
    const revision = channel.updated_at.toISOString();
    const input = { actor: operator, clientId, channelId: channel.id, revision };
    await approveConfiguration({ actor: owners[0], clientId, targetId: channel.id, kind: "channel", revision, evidence: "Approved for fixture testing" });
    for (const checkKind of ["ownership", "permissions", "local_test", "provider_accepted"] as const) {
      await recordChannelActivationEvidence({ ...input, checkKind, details: "Fixture evidence" });
    }
    await query("insert into selfserve_settings(client_id,enabled) values($1,true)", [clientId]);
    const { rows: [source] } = await query("insert into selfserve_sources(client_id,type,label) values($1,'text','Hours') returning id", [clientId]);
    await query("insert into selfserve_rules(client_id,source_id,text,ref,position,checked) values($1,$2,'Opens at 10 am','Hours',0,true)", [clientId, source.id]);
    await query("insert into onboarding_stages(client_id,stage,state) select $1,stage,'approved' from unnest(array['profile','communications','knowledge','testing']) as stage", [clientId]);

    vi.stubEnv("PRONTO_ENVIRONMENT", "production");
    await expect(activateCustomerChannel({ ...input, stagingTester: "keith" })).rejects.toThrow("staging Instagram draft");
    vi.stubEnv("PRONTO_ENVIRONMENT", "staging");
    await expect(activateCustomerChannel(input)).rejects.toThrow("delivery_observed");
    await activateCustomerChannel({ ...input, stagingTester: "@Keith" });
    await setPilotPaused(owners[0], clientId, false);

    const graph = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/999")) return Response.json({ id: "999", username: "unrelated" });
      if (path.endsWith("/222")) return Response.json({ id: "222", username: "keith" });
      if (path.endsWith("/111/messages") && init?.method === "POST") {
        expect(JSON.parse(String(init.body)).recipient).toEqual({ id: "222" });
        return Response.json({ message_id: "test-receipt" });
      }
      throw new Error("Unexpected fixture request.");
    });
    vi.stubGlobal("fetch", graph);
    const payload = { object: "instagram", entry: [entry("111", "other-one", "999"), entry("111", "keith-one")] };
    const raw = JSON.stringify(payload);
    const signature = "sha256=" + createHmac("sha256", process.env.META_APP_SECRET!).update(raw).digest("hex");
    const signed = () => new Request("http://localhost:3000/api/webhooks/instagram", { method: "POST", body: raw, headers: { "x-hub-signature-256": signature } });
    expect(await (await webhookPost(signed())).json()).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(await (await webhookPost(signed())).json()).toMatchObject({ accepted: 1, duplicates: 1 });
    expect((await query("select external_message_id from messages where client_id=$1", [clientId])).rows).toEqual([{ external_message_id: "keith-one" }]);
    const reply = { channelId: channel.id, clientId, text: "10 am", externalThreadId: "222" };
    await expect(sendChannelText({ ...reply, externalThreadId: "999" })).rejects.toThrow("Staging test recipient not allowed");
    await expect(sendChannelText(reply)).resolves.toEqual({ providerMessageId: "test-receipt" });
    expect(graph).toHaveBeenCalledTimes(3);

    vi.stubEnv("PRONTO_ENVIRONMENT", "production");
    expect(await (await webhookPost(signed())).json()).toMatchObject({ accepted: 0 });
    await expect(sendChannelText(reply)).rejects.toThrow("Staging test recipient not allowed");
  });
  it("handles expiry and authentication failure without retrying a revoked credential", async () => {
    const { channel } = await connect();
    await query("update channels set status='active' where client_id=$1 and id=$2", [clients[0], channel.id]);
    await recordOutboundHealth(channel.id, clients[0], new ProviderSendError("Instagram", 400, 190));
    expect((await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[0], channel.id])).rows[0].settings.connectionState).toBe("revoked");
    account = "333"; const other = (await connect(1)).channel;
    const credentials = decryptChannelCredentials(other).credentials; credentials.tokenExpiresAt = new Date(Date.now() - 1000).toISOString();
    const { encryptedChannelCredentialValues } = await import("@/lib/channels/credentials"); const encrypted = encryptedChannelCredentialValues(credentials);
    await query("update channels set encrypted_credentials=$3,credentials_encryption_nonce=$4,credentials_encryption_tag=$5 where client_id=$1 and id=$2", [clients[1], other.id, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
    await expirePilotConnections();
    expect((await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[1], other.id])).rows[0].settings.connectionState).toBe("expired");
    // A DM to the expired account is kept for the owner and never answered.
    expect(await ingestPilotInstagramPayload({ object: "instagram", entry: [entry("333", "after-expiry")] })).toMatchObject({ accepted: 1 });
    expect((await query("select metadata->>'connectionState' state from messages where client_id=$1", [clients[1]])).rows).toEqual([{ state: "expired" }]);
    expect((await query("select id from inbound_jobs where client_id=$1", [clients[1]])).rowCount).toBe(0);
  });
  it("accepts deauthorisation only when signed by this app", async () => {
    const { channel } = await connect();
    const body = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "880" })).toString("base64url");
    const signature = createHmac("sha256", process.env.META_APP_SECRET!).update(body).digest("base64url");
    expect((await deauthorizePost(new Request("http://localhost:3000/api/webhooks/meta/deauthorize", { method: "POST", body: new URLSearchParams({ signed_request: "bad." + body }) }))).status).toBe(400);
    expect((await deauthorizePost(new Request("http://localhost:3000/api/webhooks/meta/deauthorize", { method: "POST", body: new URLSearchParams({ signed_request: signature + "." + body }) }))).status).toBe(200);
    expect((await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[0], channel.id])).rows[0].settings.connectionState).toBe("revoked");
  });
  const signedRequest = (payload: Record<string, unknown>) => {
    const body = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", issued_at: 1, ...payload })).toString("base64url");
    return createHmac("sha256", process.env.META_APP_SECRET!).update(body).digest("base64url") + "." + body;
  };
  const deauthorize = (userId: string) => deauthorizePost(new Request("http://localhost:3000/api/webhooks/meta/deauthorize",
    { method: "POST", body: new URLSearchParams({ signed_request: signedRequest({ user_id: userId }) }) }));
  const state = async (index: number, channelId: string) =>
    (await query<Channel>("select * from channels where client_id=$1 and id=$2", [clients[index], channelId])).rows[0];
  it("matches deauthorisation by any stored Meta id, the account id, or an older row's debug_token id", async () => {
    const first = (await connect()).channel; account = "333"; const second = (await connect(1)).channel;
    expect((await deauthorize("777")).status).toBe(200);
    expect((await state(0, first.id)).settings.connectionState).toBe("connected");
    // The /me id recorded at connection time (the app-scoped user for user tokens).
    expect((await deauthorize("881")).status).toBe(200);
    expect((await state(0, first.id)).settings.connectionState).toBe("revoked");
    expect((await state(1, second.id)).settings.connectionState).toBe("revoked");
    // Rows saved before metaUserIds existed still match the debug_token id; the
    // Instagram account id also matches.
    account = "444"; await query("update channels set external_id=null where client_id=$1", [clients[0]]);
    const legacy = (await connect()).channel;
    await query("update channels set settings=settings-'metaUserIds' where client_id=$1 and id=$2", [clients[0], legacy.id]);
    expect((await deauthorize("880")).status).toBe(200);
    expect((await state(0, legacy.id)).settings.connectionState).toBe("revoked");
    await query("update channels set external_id=null where client_id=$1", [clients[0]]);
    account = "555"; const byAccount = (await connect()).channel;
    expect((await deauthorize("555")).status).toBe(200);
    expect((await state(0, byAccount.id))).toMatchObject({ status: "disabled", encrypted_credentials: null });
  });
  it("answers Meta data-deletion callbacks with a status URL and confirmation code", async () => {
    const { channel } = await connect();
    const call = (signed: string) => dataDeletionPost(new Request("http://localhost:3000/api/webhooks/meta/data-deletion",
      { method: "POST", body: new URLSearchParams({ signed_request: signed }) }));
    const forged = signedRequest({ user_id: "880" }).replace(/^[^.]+/, "AAAA");
    expect((await call(forged)).status).toBe(400);
    const response = await call(signedRequest({ user_id: "880" }));
    expect(response.status).toBe(200);
    const json = await response.json() as { url: string; confirmation_code: string };
    expect(json.confirmation_code).toMatch(/^[A-Z0-9]{24}$/);
    expect(json.url).toBe(`http://localhost:3000/data-deletion?code=${json.confirmation_code}`);
    expect((await state(0, channel.id))).toMatchObject({ status: "disabled", encrypted_credentials: null });
    const saved = (await query("select status,matched_client_ids,matched_channel_ids,meta_user_id_sha256 from meta_data_deletion_requests where confirmation_code=$1", [json.confirmation_code])).rows[0];
    expect(saved).toMatchObject({ status: "received", matched_client_ids: [clients[0]], matched_channel_ids: [channel.id] });
    expect(saved.meta_user_id_sha256).toBe(hashMetaUserId("880"));
    expect(await metaDataDeletionStatus(json.confirmation_code)).toMatchObject({ status: "received" });
    const unknown = await (await call(signedRequest({ user_id: "123456" }))).json() as { confirmation_code: string };
    expect(await metaDataDeletionStatus(unknown.confirmation_code)).toMatchObject({ status: "no_data" });
    await query("delete from meta_data_deletion_requests where confirmation_code=any($1)", [[json.confirmation_code, unknown.confirmation_code]]);
  });
});
