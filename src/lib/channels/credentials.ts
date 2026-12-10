import { openSecret, sealSecret, sealedSecretNeedsReseal } from "@/lib/secret-envelope";

export type ChannelCredentialColumns = {
  encrypted_credentials?: string | null;
  credentials_encryption_nonce?: string | null;
  credentials_encryption_tag?: string | null;
};

export type ChannelWithCredentialColumns = {
  credentials: Record<string, unknown>;
  settings?: Record<string, unknown>;
} & ChannelCredentialColumns;

const encryptedSettingsKey = "__settingsSecrets";
const sensitiveSettingName = /token|secret|password|api[_-]?key|credential/i;

export function usesLegacyPlaintextCredentials(channel: ChannelWithCredentialColumns): boolean {
  return Object.keys(channel.credentials ?? {}).length > 0 ||
    containsSensitiveSettingKey(channel.settings);
}

function containsSensitiveSettingKey(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).some(([key, entry]) =>
    sensitiveSettingName.test(key) || containsSensitiveSettingKey(entry));
}

/** Storage context used as AES-GCM additional data for a channel's credentials. */
export function channelCredentialBinding(channelId: string): string {
  if (!channelId) throw new Error("A channel id is required to bind channel credentials.");
  return `channel:${channelId}`;
}

function rowChannelId(channel: object, explicit?: string): string | undefined {
  if (explicit) return explicit;
  const row = channel as { id?: unknown; channel_id?: unknown };
  if (typeof row.id === "string" && row.id) return row.id;
  if (typeof row.channel_id === "string" && row.channel_id) return row.channel_id;
  return undefined;
}

/**
 * Restores a channel's encrypted credentials (and encrypted webhook settings).
 * Credentials sealed with a channel binding only decrypt for that channel id,
 * which is read from `options.channelId`, the row `id`, or a draft's
 * `channel_id`. Old-format rows still decrypt with the current or previous key.
 */
export function decryptChannelCredentials<T extends ChannelWithCredentialColumns>(
  channel: T,
  options: { channelId?: string } = {},
): T {
  if (
    !channel.encrypted_credentials ||
    !channel.credentials_encryption_nonce ||
    !channel.credentials_encryption_tag
  ) {
    return channel;
  }

  const channelId = rowChannelId(channel, options.channelId);
  const decrypted = parseCredentialObject(openSecret({
    ciphertext: channel.encrypted_credentials,
    nonce: channel.credentials_encryption_nonce,
    tag: channel.credentials_encryption_tag,
  }, channelId ? channelCredentialBinding(channelId) : undefined));
  const { [encryptedSettingsKey]: settingsSecrets, ...credentials } = decrypted;
  return {
    ...channel,
    credentials,
    ...(channel.settings && settingsSecrets && typeof settingsSecrets === "object" && !Array.isArray(settingsSecrets)
      ? { settings: { ...channel.settings, ...settingsSecrets } }
      : {}),
  };
}

export function decryptChannelList<T extends ChannelWithCredentialColumns>(
  channels: T[],
): T[] {
  return channels.map((channel) => decryptChannelCredentials(channel));
}

/**
 * Encrypts a credential object for storage. Pass `channelId` for channel and
 * channel-draft rows so the ciphertext is bound to that channel. Other callers
 * (for example temporary uploads) may omit it and store an unbound value.
 */
export function encryptedChannelCredentialValues(
  credentials: Record<string, unknown>,
  options: { channelId?: string } = {},
): {
  credentials: Record<string, unknown>;
  encryptedCredentials: string | null;
  nonce: string | null;
  tag: string | null;
} {
  if (!Object.keys(credentials).length) {
    return {
      credentials: {},
      encryptedCredentials: null,
      nonce: null,
      tag: null,
    };
  }

  const encrypted = sealSecret(
    JSON.stringify(credentials),
    options.channelId ? channelCredentialBinding(options.channelId) : undefined,
  );
  return {
    credentials: {},
    encryptedCredentials: encrypted.ciphertext,
    nonce: encrypted.nonce,
    tag: encrypted.tag,
  };
}

/**
 * Whether stored channel or channel-draft credentials need rewriting by
 * `pnpm secrets:reencrypt`: old envelope, an older key, or not bound to the channel.
 */
export function channelCredentialsNeedReencryption(channel: ChannelCredentialColumns): boolean {
  if (!channel.encrypted_credentials) return false;
  return sealedSecretNeedsReseal({ ciphertext: channel.encrypted_credentials }, true);
}

export function protectChannelSettingsSecrets(
  settings: Record<string, unknown>,
  credentials: Record<string, unknown>,
  secretNames: string[],
): { settings: Record<string, unknown>; credentials: Record<string, unknown> } {
  const publicSettings = { ...settings };
  const secrets: Record<string, unknown> = {};
  for (const name of new Set([...secretNames, ...Object.keys(publicSettings).filter((key) => sensitiveSettingName.test(key))])) {
    if (publicSettings[name]) secrets[name] = publicSettings[name];
    delete publicSettings[name];
  }
  for (const value of Object.values(publicSettings)) {
    if (value && typeof value === "object" && JSON.stringify(value).match(/"[^\"]*(token|secret|password|apiKey|credential)[^\"]*"\s*:/i)) {
      throw new Error("Nested secrets are not allowed in channel settings.");
    }
  }
  return {
    settings: publicSettings,
    credentials: Object.keys(secrets).length
      ? { ...credentials, [encryptedSettingsKey]: secrets }
      : credentials,
  };
}

function parseCredentialObject(plaintext: Buffer): Record<string, unknown> {
  const parsed = JSON.parse(plaintext.toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Encrypted channel credentials did not decrypt to an object.");
  }
  return parsed as Record<string, unknown>;
}
