import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  channelCredentialsNeedReencryption,
  decryptChannelCredentials,
  encryptedChannelCredentialValues,
  protectChannelSettingsSecrets,
  usesLegacyPlaintextCredentials,
} from "@/lib/channels/credentials";
import { integrationCredentialBinding } from "@/lib/integrations/credentials";
import { currentSecretKeyId, inspectSealedSecret, openSecret, sealSecret, sealedSecretNeedsReseal } from "@/lib/secret-envelope";

describe("channel credential encryption", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("encrypts credentials at rest and restores them for server-side channel use", () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", "test-secret-material-with-at-least-32-chars");

    const encrypted = encryptedChannelCredentialValues({
      accessToken: "whatsapp-token",
      appSecret: "meta-secret",
      phoneNumberId: "phone-id",
    });

    expect(encrypted.credentials).toEqual({});
    expect(encrypted.encryptedCredentials).not.toContain("whatsapp-token");
    expect(encrypted.nonce).toEqual(expect.any(String));
    expect(encrypted.tag).toEqual(expect.any(String));

    const channel = decryptChannelCredentials({
      credentials: encrypted.credentials,
      encrypted_credentials: encrypted.encryptedCredentials,
      credentials_encryption_nonce: encrypted.nonce,
      credentials_encryption_tag: encrypted.tag,
    });

    expect(channel.credentials).toEqual({
      accessToken: "whatsapp-token",
      appSecret: "meta-secret",
      phoneNumberId: "phone-id",
    });
  });

  it("does not require encryption material for empty credential payloads", () => {
    const encrypted = encryptedChannelCredentialValues({});

    expect(encrypted).toEqual({
      credentials: {},
      encryptedCredentials: null,
      nonce: null,
      tag: null,
    });
  });

  it("keeps webhook secrets out of stored settings while restoring them for verification", () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", "test-secret-material-with-at-least-32-chars");
    const protectedValues = protectChannelSettingsSecrets(
      { verifyToken: "private-verify-token", ownerPhone: "6590000000" },
      { accessToken: "channel-token" },
      ["verifyToken"],
    );
    const encrypted = encryptedChannelCredentialValues(protectedValues.credentials);

    expect(protectedValues.settings).toEqual({ ownerPhone: "6590000000" });
    expect(encrypted.encryptedCredentials).not.toContain("private-verify-token");

    const channel = decryptChannelCredentials({
      settings: protectedValues.settings,
      credentials: encrypted.credentials,
      encrypted_credentials: encrypted.encryptedCredentials,
      credentials_encryption_nonce: encrypted.nonce,
      credentials_encryption_tag: encrypted.tag,
    });
    expect(channel.settings).toEqual({ ownerPhone: "6590000000", verifyToken: "private-verify-token" });
    expect(channel.credentials).toEqual({ accessToken: "channel-token" });
  });

  it("detects legacy plaintext webhook secrets even when credentials are empty", () => {
    expect(usesLegacyPlaintextCredentials({ credentials: {}, settings: { verifyToken: "legacy-secret" } })).toBe(true);
    expect(usesLegacyPlaintextCredentials({ credentials: { accessToken: "legacy-token" }, settings: {} })).toBe(true);
    expect(usesLegacyPlaintextCredentials({ credentials: {}, settings: { nested: { apiKey: "legacy-secret" } } })).toBe(true);
    expect(usesLegacyPlaintextCredentials({ credentials: {}, settings: { ownerPhone: "6590000000" } })).toBe(false);
  });
});

describe("versioned secret envelope and key rotation", () => {
  const oldKey = "old-secret-material-with-at-least-32-characters";
  const newKey = "new-secret-material-with-at-least-32-characters";
  const channelId = "8f9a3f0e-55b2-4a63-9b0e-4d1e1f0c1a01";
  const otherChannelId = "2b1c3d4e-0000-4000-8000-000000000002";

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Reproduces the pre-envelope format: SHA-256-derived key, no AAD, bare base64 ciphertext.
  function legacySeal(material: string, value: Record<string, unknown>) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(material).digest(), nonce);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return {
      credentials: {},
      encrypted_credentials: ciphertext.toString("base64"),
      credentials_encryption_nonce: nonce.toString("base64"),
      credentials_encryption_tag: cipher.getAuthTag().toString("base64"),
    };
  }

  it("writes a key id and channel binding and refuses the ciphertext on another channel", () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
    const encrypted = encryptedChannelCredentialValues({ accessToken: "token" }, { channelId });
    expect(encrypted.encryptedCredentials).toMatch(new RegExp(`^pcv2:${currentSecretKeyId()}:b:`));
    const row = {
      id: channelId, credentials: {}, encrypted_credentials: encrypted.encryptedCredentials,
      credentials_encryption_nonce: encrypted.nonce, credentials_encryption_tag: encrypted.tag,
    };
    expect(decryptChannelCredentials(row).credentials).toEqual({ accessToken: "token" });
    expect(() => decryptChannelCredentials({ ...row, id: otherChannelId })).toThrow();
    // A draft row identifies its channel through channel_id.
    const draft = { ...row, id: undefined, channel_id: channelId };
    expect(decryptChannelCredentials(draft).credentials).toEqual({ accessToken: "token" });
    expect(() => decryptChannelCredentials({ ...row, id: undefined })).toThrow("bound");
    // Rewriting the header to claim the value is unbound breaks authentication.
    const forged = { ...row, encrypted_credentials: encrypted.encryptedCredentials!.replace(":b:", ":u:") };
    expect(() => decryptChannelCredentials(forged)).toThrow();
    expect(channelCredentialsNeedReencryption(row)).toBe(false);
  });

  it("keeps reading legacy rows and unbound payloads such as temporary uploads", () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
    const legacy = legacySeal(newKey, { accessToken: "legacy-token" });
    expect(decryptChannelCredentials({ ...legacy, id: channelId }).credentials).toEqual({ accessToken: "legacy-token" });
    expect(channelCredentialsNeedReencryption(legacy)).toBe(true);

    const upload = encryptedChannelCredentialValues({ name: "menu.pdf", type: "application/pdf", data: "AA==" });
    expect(upload.encryptedCredentials).toMatch(/^pcv2:[0-9a-f]{16}:u:/);
    expect(decryptChannelCredentials({
      credentials: {}, encrypted_credentials: upload.encryptedCredentials,
      credentials_encryption_nonce: upload.nonce, credentials_encryption_tag: upload.tag,
    }).credentials).toMatchObject({ name: "menu.pdf" });
  });

  it("decrypts old-key rows only while PRONTO_SECRETS_KEY_PREVIOUS is set", () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", oldKey);
    const oldKeyId = currentSecretKeyId();
    const v2 = encryptedChannelCredentialValues({ accessToken: "v2-token" }, { channelId });
    const v2Row = { id: channelId, credentials: {}, encrypted_credentials: v2.encryptedCredentials,
      credentials_encryption_nonce: v2.nonce, credentials_encryption_tag: v2.tag };
    const legacyRow = { ...legacySeal(oldKey, { accessToken: "legacy-token" }), id: channelId };

    vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
    expect(currentSecretKeyId()).not.toBe(oldKeyId);
    expect(() => decryptChannelCredentials(v2Row)).toThrow(oldKeyId);
    expect(() => decryptChannelCredentials(legacyRow)).toThrow();

    vi.stubEnv("PRONTO_SECRETS_KEY_PREVIOUS", oldKey);
    expect(decryptChannelCredentials(v2Row).credentials).toEqual({ accessToken: "v2-token" });
    expect(decryptChannelCredentials(legacyRow).credentials).toEqual({ accessToken: "legacy-token" });
    expect(channelCredentialsNeedReencryption(v2Row)).toBe(true);

    const resealed = encryptedChannelCredentialValues(decryptChannelCredentials(v2Row).credentials, { channelId });
    expect(inspectSealedSecret({ ciphertext: resealed.encryptedCredentials! })).toEqual({
      format: "v2", keyId: currentSecretKeyId(), bound: true,
    });
    vi.stubEnv("PRONTO_SECRETS_KEY_PREVIOUS", "");
    expect(decryptChannelCredentials({ ...v2Row, encrypted_credentials: resealed.encryptedCredentials,
      credentials_encryption_nonce: resealed.nonce, credentials_encryption_tag: resealed.tag }).credentials)
      .toEqual({ accessToken: "v2-token" });
  });

  it("binds integration keys to their business, provider and label", () => {
    vi.stubEnv("PRONTO_SECRETS_KEY", newKey);
    const binding = integrationCredentialBinding({ clientId: "client-a", provider: "chope", label: null });
    const sealed = sealSecret("integration-key", binding);
    expect(openSecret(sealed, binding).toString("utf8")).toBe("integration-key");
    expect(() => openSecret(sealed, integrationCredentialBinding({ clientId: "client-b", provider: "chope" }))).toThrow();
    expect(sealedSecretNeedsReseal(sealed, true)).toBe(false);
  });
});
