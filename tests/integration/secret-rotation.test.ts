// @vitest-environment node
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool, query } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { decryptChannelCredentials } from "@/lib/channels/credentials";
import { resolveIntegrationCredential } from "@/lib/integrations/credentials";
import { openFile } from "@/lib/self-serve/files";
import { reencryptStoredSecrets } from "@/lib/secret-reencryption";
import { currentSecretKeyId, inspectSealedSecret } from "@/lib/secret-envelope";
import { openMfaSecret, sealMfaSecret } from "@/lib/mfa";
import type { Channel } from "@/lib/types";


const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
const oldKey = "rotation-old-secret-material-with-32-plus-chars";
const newKey = "rotation-new-secret-material-with-32-plus-chars";

// The pre-envelope format: SHA-256 of the key material, no AAD, bare base64.
function legacySeal(material: string, value: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(material).digest(), nonce);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

suite("PRONTO_SECRETS_KEY rotation and re-encryption", () => {
  let clientId: string, pilotId: string, whatsappId: string, sourceId: string;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    vi.stubEnv("PRONTO_SECRETS_KEY", oldKey);
    clientId = randomUUID(); pilotId = randomUUID(); whatsappId = randomUUID();
    await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$1::text,$1::text,'fnb','Clear')", [clientId]);
    const pilot = legacySeal(oldKey, JSON.stringify({ accessToken: "pilot-token", appSecret: "copied-meta-app-secret", igUserId: "111" }));
    await query(`insert into channels(id,client_id,kind,name,status,external_id,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,'instagram','Pilot','draft','111',$3,$4,$5,$6)`,
    [pilotId, clientId, { privatePilot: true, authMode: "unified_login", metaAppId: "1234" }, pilot.ciphertext, pilot.nonce, pilot.tag]);
    // A managed WhatsApp channel keeps its own operator-entered app secret; it still has legacy plaintext.
    await query(`insert into channels(id,client_id,kind,name,status,settings,credentials) values($1,$2,'whatsapp','WA','draft',$3,$4)`,
      [whatsappId, clientId, { verifyToken: "plain-verify-token" }, { accessToken: "wa-token", appSecret: "wa-app-secret", phoneNumberId: "1" }]);
    const draft = legacySeal(oldKey, JSON.stringify({ accessToken: "draft-token" }));
    await query(`insert into channel_drafts(channel_id,client_id,base_updated_at,status,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,now(),'draft',$3,$4,$5)`, [pilotId, clientId, draft.ciphertext, draft.nonce, draft.tag]);
    const integration = legacySeal(oldKey, "chope-api-key");
    await query(`insert into integration_credentials(client_id,provider,encrypted_api_key,encryption_nonce,encryption_tag) values($1,'shopify',$2,$3,$4)`,
      [clientId, integration.ciphertext, integration.nonce, integration.tag]);
    const upload = legacySeal(oldKey, JSON.stringify({ name: "menu.txt", type: "text/plain", data: "aGk=" }));
    sourceId = (await query<{ id: string }>(`insert into selfserve_sources(client_id,type,label,transient_file) values($1,'file','Menu',$2) returning id`,
      [clientId, { credentials: {}, encrypted_credentials: upload.ciphertext, credentials_encryption_nonce: upload.nonce, credentials_encryption_tag: upload.tag }])).rows[0].id;
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=$1", [clientId]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });

  const channel = async (id: string) => (await query<Channel>("select * from channels where id=$1", [id])).rows[0];

  it("dry-runs by default, rotates every stored secret, drops the pilot app secret and is idempotent", async () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
    vi.stubEnv("PRONTO_SECRETS_KEY_PREVIOUS", oldKey);
    const before = await channel(pilotId);

    const planned = await reencryptStoredSecrets({ apply: false, clientIds: [clientId] });
    expect(planned.changes.map((change) => change.table).sort()).toEqual([
      "channel_drafts", "channels", "channels", "integration_credentials", "selfserve_sources",
    ]);
    expect(planned.changes.find((change) => change.id === pilotId)?.reasons).toEqual(["envelope", "stored_app_secret"]);
    expect(planned.changes.find((change) => change.id === whatsappId)?.reasons).toEqual(["plaintext"]);
    expect((await channel(pilotId)).encrypted_credentials).toBe(before.encrypted_credentials);

    const applied = await reencryptStoredSecrets({ apply: true, clientIds: [clientId] });
    expect(applied.changes).toHaveLength(5);
    expect((await reencryptStoredSecrets({ apply: true, clientIds: [clientId] })).changes).toEqual([]);

    // Everything now opens with the new key alone.
    vi.stubEnv("PRONTO_SECRETS_KEY_PREVIOUS", "");
    const pilot = await channel(pilotId);
    expect(inspectSealedSecret({ ciphertext: pilot.encrypted_credentials! })).toEqual({ format: "v2", keyId: currentSecretKeyId(), bound: true });
    expect(decryptChannelCredentials(pilot).credentials).toEqual({ accessToken: "pilot-token", igUserId: "111" });
    expect(pilot.updated_at).toEqual(before.updated_at);
    const whatsapp = await channel(whatsappId);
    expect(whatsapp.credentials).toEqual({});
    expect(whatsapp.settings).toEqual({});
    expect(decryptChannelCredentials(whatsapp)).toMatchObject({
      credentials: { accessToken: "wa-token", appSecret: "wa-app-secret", phoneNumberId: "1" },
      settings: { verifyToken: "plain-verify-token" },
    });
    const draft = (await query("select * from channel_drafts where channel_id=$1", [pilotId])).rows[0];
    expect(decryptChannelCredentials({ ...draft, credentials: {} }).credentials).toEqual({ accessToken: "draft-token" });
    await expect(resolveIntegrationCredential({ clientId, provider: "shopify" })).resolves.toMatchObject({ apiKey: "chope-api-key" });
    const source = (await query("select transient_file from selfserve_sources where id=$1", [sourceId])).rows[0];
    expect(openFile(source.transient_file)).toEqual({ name: "menu.txt", type: "text/plain", data: "aGk=" });

    // A bound ciphertext moved onto another channel row is rejected.
    await query("update channels set encrypted_credentials=$2,credentials_encryption_nonce=$3,credentials_encryption_tag=$4 where id=$1",
      [whatsappId, pilot.encrypted_credentials, pilot.credentials_encryption_nonce, pilot.credentials_encryption_tag]);
    const moved = await channel(whatsappId);
    expect(() => decryptChannelCredentials(moved)).toThrow();
  });

  it("rotates operator authenticator secrets only when included, bound to their own user", async () => {
    const operatorId = randomUUID(), otherId = randomUUID();
    await query("insert into users(id,email,name,role,password_hash) values($1,$2,'Op','operator','x')",
      [operatorId, `${operatorId}@fixture.invalid`]);
    vi.stubEnv("PRONTO_SECRETS_KEY", oldKey);
    await query("insert into user_mfa_totp(user_id,secret_encrypted,confirmed_at) values($1,$2,now())",
      [operatorId, sealMfaSecret("JBSWY3DPEHPK3PXP", operatorId)]);
    try {
      vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
      vi.stubEnv("PRONTO_SECRETS_KEY_PREVIOUS", oldKey);
      // Business-scoped runs never touch operator secrets.
      expect((await reencryptStoredSecrets({ apply: false, clientIds: [clientId] })).changes
        .some((change) => change.table === "user_mfa_totp")).toBe(false);
      const applied = await reencryptStoredSecrets({ apply: true, clientIds: [clientId], operatorUserIds: [operatorId] });
      expect(applied.changes.filter((change) => change.id === operatorId)).toEqual([
        { table: "user_mfa_totp", id: operatorId, clientId: null, reasons: ["envelope"] },
      ]);
      vi.stubEnv("PRONTO_SECRETS_KEY_PREVIOUS", "");
      const stored = (await query("select secret_encrypted from user_mfa_totp where user_id=$1", [operatorId])).rows[0];
      expect(openMfaSecret(stored.secret_encrypted, operatorId)).toBe("JBSWY3DPEHPK3PXP");
      expect(() => openMfaSecret(stored.secret_encrypted, otherId)).toThrow();
    } finally {
      await query("delete from user_mfa_totp where user_id=$1", [operatorId]);
      await query("delete from users where id=$1", [operatorId]);
    }
  });

  it("refuses to run when a row cannot be decrypted, leaving it unchanged", async () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
    const before = await channel(pilotId);
    await expect(reencryptStoredSecrets({ apply: true, clientIds: [clientId] })).rejects.toThrow();
    expect((await channel(pilotId)).encrypted_credentials).toBe(before.encrypted_credentials);
  });
});
