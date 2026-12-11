import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { query } from "@/lib/db";
import { disablePilotConnection } from "@/lib/channels/instagram-pilot";

/**
 * Meta deauthorise and data-deletion callbacks POST `signed_request=<sig>.<payload>`
 * (form encoded). `sig` is base64url HMAC-SHA256 of the base64url payload with the
 * app secret; the payload JSON carries `algorithm`, `issued_at` and `user_id`.
 *
 * For Facebook Login for Business (the Unified Login used by the private pilot),
 * `user_id` is the app-scoped id of the person who removed the app or asked for
 * deletion. The connect flow can only observe the id behind its token: debug_token
 * `user_id` and `/me` `id`. For a user access token that is the same app-scoped id;
 * for a business-integration system-user token it is the system user, and Meta
 * does not tell us the human's id. Matching therefore accepts any id stored for
 * the connection plus the connected Instagram account id. This still needs a live
 * staging removal to confirm which id Meta sends for our configuration.
 */
export type MetaSignedRequest = { userId: string; issuedAt: number | null };

export function verifyMetaSignedRequest(formBody: string, appSecret: string): MetaSignedRequest {
  const [signature, body, extra] = (new URLSearchParams(formBody).get("signed_request") ?? "").split(".");
  if (!signature || !body || extra !== undefined) throw new Error("Invalid signature.");
  const expected = createHmac("sha256", appSecret).update(body).digest();
  const supplied = Buffer.from(signature, "base64url");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error("Invalid signature.");
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
  if (typeof payload.algorithm !== "string" || payload.algorithm.toUpperCase() !== "HMAC-SHA256") throw new Error("Invalid algorithm.");
  const userId = typeof payload.user_id === "number" ? String(payload.user_id) : payload.user_id;
  if (typeof userId !== "string" || !/^\d{1,32}$/.test(userId)) throw new Error("Invalid account.");
  return { userId, issuedAt: typeof payload.issued_at === "number" ? payload.issued_at : null };
}

/** Private-pilot Instagram channels connected by (or for) this Meta user id. */
export async function pilotChannelsForMetaUser(appId: string, metaUserId: string) {
  return (await query<{ id: string; client_id: string }>(
    `select id, client_id from channels
     where kind = 'instagram' and settings->>'privatePilot' = 'true' and settings->>'metaAppId' = $1
       and (settings->>'metaSystemUserId' = $2
         or coalesce(settings->'metaUserIds', '[]'::jsonb) @> jsonb_build_array($2::text)
         or external_id = $2)
     order by id`,
    [appId, metaUserId],
  )).rows;
}

export async function revokePilotChannelsForMetaUser(appId: string, metaUserId: string) {
  const channels = await pilotChannelsForMetaUser(appId, metaUserId);
  for (const channel of channels) await disablePilotConnection(channel.client_id, channel.id, "revoked");
  return channels;
}

export function newDeletionConfirmationCode(): string {
  // 96 random bits as 24 uppercase hex characters: an unguessable public status lookup key.
  return randomBytes(12).toString("hex").toUpperCase();
}

export function hashMetaUserId(metaUserId: string): string {
  return createHash("sha256").update(`meta-user:${metaUserId}`).digest("hex");
}

export async function recordMetaDataDeletionRequest(input: {
  appId: string; metaUserId: string; channels: { id: string; client_id: string }[];
}): Promise<string> {
  const code = newDeletionConfirmationCode();
  await query(
    `insert into meta_data_deletion_requests
       (confirmation_code, meta_app_id, meta_user_id_sha256, matched_client_ids, matched_channel_ids, status)
     values ($1, $2, $3, $4::uuid[], $5::uuid[], $6)`,
    [code, input.appId, hashMetaUserId(input.metaUserId),
      [...new Set(input.channels.map((channel) => channel.client_id))],
      input.channels.map((channel) => channel.id),
      input.channels.length ? "received" : "no_data"],
  );
  return code;
}

export async function metaDataDeletionStatus(code: string) {
  if (!/^[A-Z0-9]{16,64}$/.test(code)) return null;
  return (await query<{ status: string; created_at: Date; completed_at: Date | null }>(
    "select status, created_at, completed_at from meta_data_deletion_requests where confirmation_code = $1",
    [code],
  )).rows[0] ?? null;
}
