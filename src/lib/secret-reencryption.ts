import {
  channelCredentialsNeedReencryption, decryptChannelCredentials, encryptedChannelCredentialValues,
  protectChannelSettingsSecrets, usesLegacyPlaintextCredentials, type ChannelWithCredentialColumns,
} from "@/lib/channels/credentials";
import { integrationCredentialBinding } from "@/lib/integrations/credentials";
import { transaction, type Queryable } from "@/lib/db";
import { mfaSecretNeedsReseal, openMfaSecret, sealMfaSecret } from "@/lib/mfa";
import { currentSecretKeyId, openSecret, sealSecret, sealedSecretNeedsReseal } from "@/lib/secret-envelope";

/**
 * Rewrites every stored secret under the current PRONTO_SECRETS_KEY using the
 * versioned envelope (key id + binding). Dry-run unless `apply` is true.
 * Idempotent: rows already sealed by the current key with the expected binding
 * (and without a stored private-pilot app secret) are left untouched.
 */
export type ReencryptionChange = {
  table: "channels" | "channel_drafts" | "integration_credentials" | "selfserve_sources" | "selfserve_voice_sessions"
    | "user_mfa_totp";
  id: string;
  /** Null for operator authenticator secrets, which belong to no business. */
  clientId: string | null;
  reasons: string[];
};

export type ReencryptionReport = {
  apply: boolean;
  keyId: string;
  scanned: number;
  changes: ReencryptionChange[];
};

type ChannelRow = ChannelWithCredentialColumns & {
  id: string; client_id: string; kind: string; settings: Record<string, unknown>;
};
type DraftRow = ChannelWithCredentialColumns & { channel_id: string; client_id: string };
type IntegrationRow = {
  id: string; client_id: string; provider: string; label: string | null;
  encrypted_api_key: string; encryption_nonce: string; encryption_tag: string;
};
type TransientRow = { id: string; client_id: string; transient_file: Record<string, unknown> | null };

function isPilotUnifiedChannel(row: { settings?: Record<string, unknown> }): boolean {
  return row.settings?.privatePilot === true && row.settings?.authMode === "unified_login";
}

function sealedReasons(row: ChannelWithCredentialColumns): string[] {
  const reasons: string[] = [];
  if (usesLegacyPlaintextCredentials(row)) reasons.push("plaintext");
  if (channelCredentialsNeedReencryption(row)) reasons.push("envelope");
  return reasons;
}

export async function reencryptStoredSecrets(options: {
  apply: boolean;
  /** Limit the run to these businesses (tests, or a staged rollout). Default: every row. */
  clientIds?: string[];
  /** Also re-encrypt these operators' authenticator secrets in a business-scoped run (tests, staged rollout). */
  operatorUserIds?: string[];
  log?: (change: ReencryptionChange) => void;
}): Promise<ReencryptionReport> {
  const report: ReencryptionReport = { apply: options.apply, keyId: currentSecretKeyId(), scanned: 0, changes: [] };
  const record = (change: ReencryptionChange | null) => {
    report.scanned += 1;
    if (!change) return;
    report.changes.push(change);
    options.log?.(change);
  };
  // Each row is rewritten in its own short transaction under a row lock, so a
  // concurrent save is never overwritten with stale credentials.
  const run = <T>(work: (db: Queryable) => Promise<T>) => transaction(async (db) => {
    const result = await work(db);
    if (!options.apply) throw new DryRun(result);
    return result;
  }).catch((error: unknown) => {
    if (error instanceof DryRun) return error.result as T;
    throw error;
  });

  const scope = options.clientIds ?? null;
  const ids = async (sql: string) => (await transaction((db) => db.query<{ id: string }>(sql, [scope]))).rows.map((row) => row.id);

  for (const id of await ids("select id from channels where ($1::uuid[] is null or client_id = any($1)) order by id")) {
    record(await run(async (db) => {
      const channel = (await db.query<ChannelRow>("select * from channels where id = $1 for update", [id])).rows[0];
      if (!channel) return null;
      const reasons = sealedReasons(channel);
      const decrypted = decryptChannelCredentials(channel);
      const pilot = isPilotUnifiedChannel(channel);
      if (pilot && "appSecret" in decrypted.credentials) reasons.push("stored_app_secret");
      if (!reasons.length) return null;
      const protectedValues = protectChannelSettingsSecrets(
        { ...decrypted.settings, ...channel.settings },
        { ...decrypted.credentials, ...channel.credentials }, [],
      );
      // Private-pilot channels read META_APP_SECRET from the environment.
      const credentials = { ...protectedValues.credentials };
      if (pilot) delete credentials.appSecret;
      const encrypted = encryptedChannelCredentialValues(credentials, { channelId: channel.id });
      await db.query(
        `update channels set settings = $3::jsonb, credentials = $4::jsonb,
           encrypted_credentials = $5, credentials_encryption_nonce = $6,
           credentials_encryption_tag = $7
         where id = $1 and client_id = $2`,
        [channel.id, channel.client_id, JSON.stringify(protectedValues.settings),
          JSON.stringify(encrypted.credentials), encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag],
      );
      return { table: "channels" as const, id: channel.id, clientId: channel.client_id, reasons };
    }));
  }

  for (const id of await ids("select channel_id as id from channel_drafts where ($1::uuid[] is null or client_id = any($1)) order by channel_id")) {
    record(await run(async (db) => {
      const draft = (await db.query<DraftRow>("select * from channel_drafts where channel_id = $1 for update", [id])).rows[0];
      if (!draft || !channelCredentialsNeedReencryption(draft)) return null;
      const { credentials } = decryptChannelCredentials({ ...draft, credentials: {}, settings: undefined });
      const encrypted = encryptedChannelCredentialValues(credentials, { channelId: draft.channel_id });
      await db.query(
        `update channel_drafts set encrypted_credentials = $3, credentials_encryption_nonce = $4,
           credentials_encryption_tag = $5 where channel_id = $1 and client_id = $2`,
        [draft.channel_id, draft.client_id, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag],
      );
      return { table: "channel_drafts" as const, id: draft.channel_id, clientId: draft.client_id, reasons: ["envelope"] };
    }));
  }

  for (const id of await ids("select id from integration_credentials where ($1::uuid[] is null or client_id = any($1)) order by id")) {
    record(await run(async (db) => {
      const row = (await db.query<IntegrationRow>("select * from integration_credentials where id = $1 for update", [id])).rows[0];
      if (!row || !sealedSecretNeedsReseal({ ciphertext: row.encrypted_api_key }, true)) return null;
      const binding = integrationCredentialBinding({ clientId: row.client_id, provider: row.provider, label: row.label });
      const plaintext = openSecret({ ciphertext: row.encrypted_api_key, nonce: row.encryption_nonce, tag: row.encryption_tag }, binding);
      const sealed = sealSecret(plaintext, binding);
      await db.query(
        `update integration_credentials set encrypted_api_key = $3, encryption_nonce = $4, encryption_tag = $5
         where id = $1 and client_id = $2`,
        [row.id, row.client_id, sealed.ciphertext, sealed.nonce, sealed.tag],
      );
      return { table: "integration_credentials" as const, id: row.id, clientId: row.client_id, reasons: ["envelope"] };
    }));
  }

  // Temporary self-serve uploads use the same helpers without a channel binding.
  for (const table of ["selfserve_sources", "selfserve_voice_sessions"] as const) {
    for (const id of await ids(`select id from ${table} where transient_file is not null and ($1::uuid[] is null or client_id = any($1)) order by id`)) {
      record(await run(async (db) => {
        const row = (await db.query<TransientRow>(`select id, client_id, transient_file from ${table} where id = $1 for update`, [id])).rows[0];
        const file = row?.transient_file as (ChannelWithCredentialColumns & Record<string, unknown>) | null | undefined;
        if (!row || !file?.encrypted_credentials ||
          !sealedSecretNeedsReseal({ ciphertext: String(file.encrypted_credentials) }, false)) return null;
        const { credentials } = decryptChannelCredentials({ ...file, credentials: {} });
        const encrypted = encryptedChannelCredentialValues(credentials);
        await db.query(`update ${table} set transient_file = $3::jsonb where id = $1 and client_id = $2`, [row.id, row.client_id,
          JSON.stringify({ ...file, credentials: {}, encrypted_credentials: encrypted.encryptedCredentials,
            credentials_encryption_nonce: encrypted.nonce, credentials_encryption_tag: encrypted.tag })]);
        return { table, id: row.id, clientId: row.client_id, reasons: ["envelope"] };
      }));
    }
  }

  // Operator authenticator secrets belong to no business: an unscoped run covers them all, and a
  // business-scoped run only the operators named in operatorUserIds.
  const operatorScope = scope ? options.operatorUserIds ?? [] : null;
  if (!operatorScope || operatorScope.length) {
    const mfaIds = (await transaction((db) => db.query<{ id: string }>(
      "select user_id as id from user_mfa_totp where ($1::uuid[] is null or user_id = any($1)) order by user_id",
      [operatorScope]))).rows.map((row) => row.id);
    for (const id of mfaIds) {
      record(await run(async (db) => {
        const row = (await db.query<{ user_id: string; secret_encrypted: string | null; pending_secret_encrypted: string | null }>(
          "select user_id, secret_encrypted, pending_secret_encrypted from user_mfa_totp where user_id = $1 for update", [id])).rows[0];
        if (!row) return null;
        const reseal = (value: string | null) => value && mfaSecretNeedsReseal(value)
          ? sealMfaSecret(openMfaSecret(value, row.user_id), row.user_id) : value;
        const secret = reseal(row.secret_encrypted), pending = reseal(row.pending_secret_encrypted);
        if (secret === row.secret_encrypted && pending === row.pending_secret_encrypted) return null;
        await db.query("update user_mfa_totp set secret_encrypted = $2, pending_secret_encrypted = $3, updated_at = now() where user_id = $1",
          [row.user_id, secret, pending]);
        return { table: "user_mfa_totp" as const, id: row.user_id, clientId: null, reasons: ["envelope"] };
      }));
    }
  }

  return report;
}

class DryRun {
  constructor(readonly result: unknown) {}
}
