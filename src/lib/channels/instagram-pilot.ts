import type { SessionUser } from "@/lib/auth";
import { query, transaction } from "@/lib/db";
import { recordAuditLog } from "@/lib/audit";
import { assertPilotActivation, pilotSettings, setPilotPaused } from "@/lib/private-pilot";
import { requireStaffCapability } from "@/lib/staff-permissions";
import { decryptChannelCredentials, encryptedChannelCredentialValues } from "@/lib/channels/credentials";
import { privatePilotEnabled, requirePrivatePilot } from "@/lib/pilot-policy";
import { isInstagramTokenExpired } from "./instagram";
import { createInstagramLoginState, verifyInstagramLoginState } from "./instagram-login";
import { pilotMetaConfig, nonceHash, unifiedAuthorizationUrl, exchangeUnifiedCode, ensureUnifiedSubscription, unifiedGraph } from "./instagram-unified";
import { instagramPhotoUrl } from "./instagram-profile-data";
import { receivesWhileDisconnected } from "./inbound-disconnected";
import { formatDate } from "@/lib/date-format";
import type { Channel } from "@/lib/types";
import { activateConnectedInstagram } from "@/lib/channel-activation";
import { logWarn } from "@/lib/logger";
import { InstagramConnectionError, instagramConnectionReason, type InstagramConnectionReason } from "./instagram-connection-result";

export async function pilotInstagramPhoto(channel: Channel, appId?: string) {
  const accountId = channel.external_id;
  if (!appId || channel.kind !== "instagram" || channel.status === "disabled" ||
    channel.settings.privatePilot !== true || channel.settings.authMode !== "unified_login" ||
    channel.settings.metaAppId !== appId || !accountId || !/^\d+$/.test(accountId)) return;

  try {
    const { credentials } = decryptChannelCredentials(channel);
    const token = credentials.accessToken;
    if (typeof token !== "string" || !token || credentials.appId !== appId || credentials.igUserId !== accountId) return;
    const profile = await unifiedGraph(accountId, token, { query: { fields: "id,profile_picture_url" }, timeoutMs: 2000 });
    if (profile.id === accountId) return instagramPhotoUrl(profile.profile_picture_url);
  } catch {
    // Account setup remains usable when Meta cannot return an avatar.
    return;
  }
}

async function invalidateWork(db: import("@/lib/db").Queryable, clientId: string, channelId: string) {
  await db.query("update private_pilot_settings set paused=true,version=version+1,updated_at=now() where client_id=$1", [clientId]);
  await db.query("update inbound_jobs set status='skipped',updated_at=now() where client_id=$1 and channel_id=$2 and status in ('pending','failed')", [clientId, channelId]);
  await db.query("update outbound_messages set status='suppressed',last_error='Instagram connection changed',updated_at=now() where client_id=$1 and channel_id=$2 and status in ('pending','failed')", [clientId, channelId]);
}
export async function startPilotInstagram(actor: SessionUser) {
  const config = pilotMetaConfig(), secret = process.env.AUTH_SECRET;
  if (!config || !secret || secret.length < 32 || !actor.clientId) throw new Error("Instagram connection is not configured.");
  const clientId = actor.clientId;
  await requireStaffCapability(actor, clientId, "channel.activate");
  return transaction(async db => {
    if (!(await db.query("select client_id from private_pilot_settings where client_id=$1 for update", [clientId])).rowCount) throw new Error("Private workspace is not configured.");
    const list = (await db.query<Channel>("select * from channels where client_id=$1 and kind='instagram' order by created_at for update", [clientId])).rows;
    if (list.length > 1) throw new Error("Ask Pronto to select the pilot account before connecting.");
    let channel = list[0];
    if (!channel) channel = (await db.query<Channel>("insert into channels(client_id,kind,name,status,settings) values($1,'instagram','Instagram','draft',$2) returning *", [clientId, { privatePilot: true, authMode: "unified_login", metaAppId: config.appId }])).rows[0];
    if (channel.settings.privatePilot !== true) throw new Error("An existing managed channel requires operator review before pilot onboarding.");
    await invalidateWork(db, clientId, channel.id);
    const revision = (await db.query<{ updated_at: Date }>("update channels set status='disabled',updated_at=now() where client_id=$1 and id=$2 returning updated_at", [clientId, channel.id])).rows[0].updated_at;
    await db.query("update instagram_oauth_attempts set consumed_at=now() where client_id=$1 and user_id=$2 and consumed_at is null", [clientId, actor.userId]);
    const { state, nonce } = createInstagramLoginState({ clientId, channelId: channel.id, userId: actor.userId }, secret);
    await db.query(`insert into instagram_oauth_attempts(nonce_hash,client_id,user_id,channel_id,channel_revision,expires_at)
      values($1,$2,$3,$4,$5,now()+interval '10 minutes')`, [nonceHash(nonce), clientId, actor.userId, channel.id, revision]);
    await recordAuditLog({ clientId, actorUserId: actor.userId, action: "instagram.connection_started", targetType: "channel", targetId: channel.id }, db);
    return { url: unifiedAuthorizationUrl(config, state), nonce };
  });
}
export async function completePilotInstagram(actor: SessionUser, input: { state: string; nonce?: string; code: string }, fetchFn = fetch) {
  const config = pilotMetaConfig(), secret = process.env.AUTH_SECRET;
  const state = config && secret ? verifyInstagramLoginState(input.state, input.nonce, secret) : null;
  if (!state || !config || actor.role !== "client" || actor.clientId !== state.clientId || actor.userId !== state.userId) throw new Error("Instagram session mismatch.");
  await requireStaffCapability(actor, state.clientId, "channel.activate");
  const attempt = (await query<{ channel_revision: Date }>(`update instagram_oauth_attempts set consumed_at=now()
    where client_id=$1 and nonce_hash=$2 and user_id=$3 and channel_id=$4 and consumed_at is null and expires_at>now() returning channel_revision`,
    [state.clientId, nonceHash(state.nonce), actor.userId, state.channelId])).rows[0];
  if (!attempt) throw new InstagramConnectionError("link_expired", "Instagram connection attempt expired or was already used.");
  const connection = await exchangeUnifiedCode(input.code, config, fetchFn);
  // A reconnect must authorise the same account; switching businesses is operator work.
  const existing = (await query<Channel>("select * from channels where client_id=$1 and id=$2", [state.clientId, state.channelId])).rows[0];
  if (!existing || existing.external_id && existing.external_id !== connection.account.id) throw new InstagramConnectionError("different_account", "Instagram account does not match this workspace.");
  let subscribed = false;
  try { await ensureUnifiedSubscription(connection.account.id, connection.token, config.appId, fetchFn); subscribed = true; } catch { /* save a draft requiring an explicit subscription check */ }
  await transaction(async db => {
    await pilotSettings(state.clientId, db, true);
    const current = (await db.query<Channel & { updated_at: Date }>("select * from channels where client_id=$1 and id=$2 for update", [state.clientId, state.channelId])).rows[0];
    if (!current || new Date(current.updated_at).getTime() !== new Date(attempt.channel_revision).getTime()) throw new Error("The connection changed. Start again.");
    // META_APP_SECRET is app-wide: it is read from the environment at use time, never copied per channel.
    const encrypted = encryptedChannelCredentialValues({ accessToken: connection.token, appId: config.appId,
      igUserId: connection.account.id, businessId: connection.businessId, configId: config.configId,
      tokenExpiresAt: connection.expiresAt, dataAccessExpiresAt: connection.dataAccessExpiresAt }, { channelId: state.channelId });
    await db.query(`update channels set external_id=$3,status='draft',name=$4,settings=$5,credentials='{}',encrypted_credentials=$6,
      credentials_encryption_nonce=$7,credentials_encryption_tag=$8,last_health_status=$9,last_health_check_at=now(),updated_at=now()
      where client_id=$1 and id=$2`, [state.clientId, state.channelId, connection.account.id, "@" + connection.account.username,
      { privatePilot: true, authMode: "unified_login", metaAppId: config.appId, metaSystemUserId: connection.systemUserId, metaUserIds: connection.metaUserIds,
        connectedUsername: connection.account.username, connectionState: subscribed ? "connected" : "subscription_check_required" },
      encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag, subscribed ? "healthy" : "degraded"]);
    await db.query("delete from channel_drafts where client_id=$1 and channel_id=$2", [state.clientId, state.channelId]);
    await recordAuditLog({ clientId: state.clientId, actorUserId: actor.userId, action: "instagram.connection_saved", targetType: "channel", targetId: state.channelId,
      metadata: { subscribed, repliesEnabled: false } }, db);
  });
  // The connection is saved whatever happens next; only switching it on can be blocked.
  const blocked = subscribed ? await switchOn(actor, state.clientId, state.channelId) : "message_delivery" as const;
  if (!subscribed) await recordBlocked(actor, state.clientId, state.channelId, "message_delivery");
  return { subscribed, activated: !blocked, ...(blocked && { reason: blocked }) };
}

/** Activates a connected account; records why when it can't. Replies stay off until the owner starts them. */
async function switchOn(actor: SessionUser, clientId: string, channelId: string): Promise<InstagramConnectionReason | null> {
  try { await activateConnectedInstagram({ actor, clientId, channelId }); return null; }
  catch (error) {
    const reason = instagramConnectionReason(error, "not_ready");
    logWarn("instagram.activation_blocked", { clientId, channelId, reason, error });
    await recordBlocked(actor, clientId, channelId, reason);
    return reason;
  }
}
const recordBlocked = (actor: SessionUser, clientId: string, channelId: string, reason: InstagramConnectionReason) =>
  recordAuditLog({ clientId, actorUserId: actor.userId, action: "instagram.activation_blocked",
    targetType: "channel", targetId: channelId, metadata: { reason } });

/**
 * Switches on accounts that couldn't be when their owner connected them, once
 * what blocked them is sorted out: conflicting rules as soon as they're
 * resolved, unconfirmed message delivery hourly, 24 times at most. Runs as the person
 * who connected the account, who must still be allowed to. Anything else needs
 * a person. Replies stay off until the owner starts them.
 */
const RETRY_INTERVAL_MS = 60_000;
let retriedAt = 0;
export async function retryBlockedActivations(options: { force?: boolean; fetchFn?: typeof fetch } = {}): Promise<number> {
  if (!privatePilotEnabled() || (!options.force && Date.now() - retriedAt < RETRY_INTERVAL_MS)) return 0;
  retriedAt = Date.now();
  const due = (await query<{ id: string; client_id: string; settings: Record<string, unknown>; user_id: string; name: string; email: string; reason: string }>(
    `select c.id, c.client_id, c.settings, u.id user_id, u.name, u.email, blocked.reason from channels c
     join lateral (select created_at, actor_user_id from audit_logs a where a.client_id=c.client_id and a.target_id=c.id
       and a.action='instagram.connection_saved' order by created_at desc limit 1) saved on true
     join lateral (select created_at, metadata->>'reason' reason from audit_logs a where a.client_id=c.client_id and a.target_id=c.id
       and a.action='instagram.activation_blocked' and a.created_at>=saved.created_at order by created_at desc limit 1) blocked on true
     join users u on u.id=saved.actor_user_id and u.client_id=c.client_id and u.role='client'
     where c.kind='instagram' and c.status='draft' and c.settings->>'privatePilot'='true' and c.settings->>'authMode'='unified_login'
       and exists (select 1 from staff_permission_grants g where g.client_id=c.client_id and g.user_id=u.id and g.permission='channel.activate')
       and c.settings->>'connectionState' in ('connected','subscription_check_required')
       and not exists (select 1 from audit_logs a where a.client_id=c.client_id and a.target_id=c.id
         and a.action in ('channel.activated_automatically','channel.activated_by_operator') and a.created_at>=saved.created_at)
       and (blocked.reason='rules_not_ready' or blocked.reason='message_delivery'
         and blocked.created_at<now()-interval '1 hour' and (select count(*) from audit_logs a where a.client_id=c.client_id and a.target_id=c.id
           and a.action='instagram.activation_blocked' and a.metadata->>'reason'='message_delivery' and a.created_at>=saved.created_at)<24)
     order by blocked.created_at limit 20`)).rows;
  let activated = 0;
  for (const row of due) {
    try {
      if (row.reason === "rules_not_ready") {
        // Ask Meta only once the rules are ready.
        try { await assertPilotActivation({ query }, row.client_id, { ...row.settings, connectionState: "connected" }); } catch { continue; }
      }
      const actor: SessionUser = { userId: row.user_id, clientId: row.client_id, role: "client", name: row.name, email: row.email };
      if (!await recheckPilotSubscription(actor, row.id, options.fetchFn)) activated++;
    } catch (error) { logWarn("instagram.activation_retry_failed", { clientId: row.client_id, channelId: row.id, error }); }
  }
  return activated;
}

/** Shows operators that an owner tried to connect and why it didn't work. */
export async function recordInstagramConnectionFailure(actor: SessionUser | null, reason: InstagramConnectionReason) {
  if (actor?.role !== "client" || !actor.clientId) return;
  await recordAuditLog({ clientId: actor.clientId, actorUserId: actor.userId, action: "instagram.connection_failed",
    targetType: "client", targetId: actor.clientId, metadata: { reason } });
}

/**
 * Start customer replies. An account connected before its checks could pass is
 * checked with Meta again and switched on first.
 */
export async function startCustomerReplies(actor: SessionUser, clientId: string, fetchFn = fetch) {
  const waiting = (await query<{ id: string }>(`select id from channels where client_id=$1 and kind='instagram' and status='draft'
    and settings->>'privatePilot'='true' and settings->>'authMode'='unified_login'
    and settings->>'connectionState' in ('connected','subscription_check_required')
    and not exists (select 1 from channels a where a.client_id=$1 and a.kind='instagram' and a.status='active')`, [clientId])).rows[0];
  if (waiting && actor.role === "client") {
    const reason = await recheckPilotSubscription(actor, waiting.id, fetchFn);
    if (reason) throw new InstagramConnectionError(reason);
  }
  await setPilotPaused(actor, clientId, false);
}
export async function disconnectPilotInstagram(actor: SessionUser, channelId: string) {
  requirePrivatePilot();
  if (!actor.clientId) throw new Error("Private workspace unavailable.");
  await requireStaffCapability(actor, actor.clientId, "channel.activate");
  await transaction(async db => {
    await db.query("select client_id from private_pilot_settings where client_id=$1 for update", [actor.clientId]);
    const channel = (await db.query<Channel>("select * from channels where client_id=$1 and id=$2 for update", [actor.clientId, channelId])).rows[0];
    if (!channel || channel.settings.privatePilot !== true) throw new Error("Private Instagram channel not found.");
    await invalidateWork(db, actor.clientId!, channelId);
    await db.query("update instagram_oauth_attempts set consumed_at=now() where client_id=$1 and channel_id=$2 and consumed_at is null", [actor.clientId, channelId]);
    await db.query(`update channels set status='disabled',credentials='{}',encrypted_credentials=null,credentials_encryption_nonce=null,
      credentials_encryption_tag=null,settings=(settings-'connectionWarning')||'{"connectionState":"disconnected"}'::jsonb,updated_at=now() where client_id=$1 and id=$2`, [actor.clientId, channelId]);
    await db.query("delete from channel_drafts where client_id=$1 and channel_id=$2", [actor.clientId, channelId]);
    await recordAuditLog({ clientId: actor.clientId, actorUserId: actor.userId, action: "instagram.disconnected", targetType: "channel", targetId: channelId }, db);
  });
}

/** Confirms message delivery with Meta, then switches the account on. Returns why it couldn't be, or null. */
export async function recheckPilotSubscription(actor: SessionUser, channelId: string, fetchFn = fetch): Promise<InstagramConnectionReason | null> {
  const config = pilotMetaConfig();
  if (!config || !actor.clientId) throw new Error("Private workspace unavailable.");
  await requireStaffCapability(actor, actor.clientId, "channel.activate");
  const channel = (await query<Channel & { updated_at: Date }>("select * from channels where client_id=$1 and id=$2", [actor.clientId, channelId])).rows[0];
  if (!channel || channel.settings.privatePilot !== true || channel.status === "active" || !channel.external_id) throw new Error("Reconnect this account before checking its subscription.");
  const credentials = decryptChannelCredentials(channel).credentials;
  if (typeof credentials.accessToken !== "string") throw new Error("Reconnect this account first.");
  try { await ensureUnifiedSubscription(channel.external_id, credentials.accessToken, config.appId, fetchFn); }
  catch (error) {
    logWarn("instagram.subscription_unconfirmed", { clientId: actor.clientId, channelId, error });
    await recordBlocked(actor, actor.clientId, channelId, "message_delivery");
    throw new InstagramConnectionError("message_delivery");
  }
  const updated = await query(`update channels set settings=settings||'{"connectionState":"connected"}'::jsonb,
    last_health_status='healthy',last_health_check_at=now(),updated_at=now() where client_id=$1 and id=$2 and date_trunc('milliseconds',updated_at)=$3 and status<>'active' returning id`,
    [actor.clientId, channelId, channel.updated_at]);
  if (!updated.rowCount) throw new Error("The connection changed. Reload before checking again.");
  return switchOn(actor, actor.clientId, channelId);
}

export async function disablePilotConnection(clientId: string, channelId: string, reason: "expired" | "revoked") {
  if (!privatePilotEnabled()) return;
  await transaction(async db => {
    const pilot = await db.query("select client_id from private_pilot_settings where client_id=$1 for update", [clientId]);
    if (!pilot.rowCount) return;
    const channel = (await db.query<Channel>("select * from channels where client_id=$1 and id=$2 for update", [clientId, channelId])).rows[0];
    if (!channel || channel.settings.privatePilot !== true) return;
    await invalidateWork(db, clientId, channelId);
    await db.query("update instagram_oauth_attempts set consumed_at=now() where client_id=$1 and channel_id=$2 and consumed_at is null", [clientId, channelId]);
    await db.query(`update channels set status='disabled',settings=(settings-'connectionWarning')||jsonb_build_object('connectionState',$3::text),
      credentials='{}',encrypted_credentials=null,credentials_encryption_nonce=null,credentials_encryption_tag=null,
      last_health_status='degraded',last_outbound_error='Instagram needs reconnection',updated_at=now() where client_id=$1 and id=$2`,
      [clientId, channelId, reason]);
    await db.query("delete from channel_drafts where client_id=$1 and channel_id=$2", [clientId, channelId]);
    await recordAuditLog({ clientId, actorUserId: null, action: "instagram." + reason, targetType: "channel", targetId: channelId }, db);
  });
}

export type PilotConnectionWarning = { kind: "token" | "data_access"; expiresAt: string };

/** Days before token or data-access expiry at which the owner and operator are warned. */
export function connectionExpiryWarningDays(): number {
  const value = Number(process.env.PRONTO_CONNECTION_EXPIRY_WARNING_DAYS);
  return Number.isFinite(value) && value >= 0 ? Math.min(60, value) : 7;
}

/** The soonest unexpired token/data-access expiry within the warning window, if any. */
export function pilotConnectionWarning(channel: Channel, now = Date.now(), days = connectionExpiryWarningDays()): PilotConnectionWarning | null {
  if (channel.settings.privatePilot !== true || channel.settings.authMode !== "unified_login") return null;
  const candidates = ([["token", channel.credentials.tokenExpiresAt], ["data_access", channel.credentials.dataAccessExpiresAt]] as const)
    .flatMap(([kind, value]) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? [{ kind, at: Date.parse(value) }] : [])
    .filter(({ at }) => at > now && at - now <= days * 86_400_000)
    .sort((a, b) => a.at - b.at);
  return candidates[0] ? { kind: candidates[0].kind, expiresAt: new Date(candidates[0].at).toISOString() } : null;
}

export async function expirePilotConnections(now = Date.now()) {
  if (!privatePilotEnabled()) return;
  const channels = (await query<Channel>("select * from channels where kind='instagram' and status<>'disabled' and settings->>'privatePilot'='true' order by id limit 100")).rows;
  for (const row of channels) {
    const channel = decryptChannelCredentials(row);
    if (isInstagramTokenExpired(channel, now)) { await disablePilotConnection(row.client_id, row.id, "expired"); continue; }
    await recordPilotConnectionWarning(row, pilotConnectionWarning(channel, now));
  }
}

// Leaves updated_at alone: it is the revision that OAuth and subscription checks compare.
async function recordPilotConnectionWarning(row: Channel, warning: PilotConnectionWarning | null) {
  const current = row.settings.connectionWarning as Partial<PilotConnectionWarning> | undefined;
  if (warning ? current?.kind === warning.kind && current.expiresAt === warning.expiresAt : !current) return;
  await transaction(async db => {
    const updated = warning
      ? await db.query(`update channels set settings=settings||jsonb_build_object('connectionWarning',$3::jsonb)
          where client_id=$1 and id=$2 and status<>'disabled' returning id`, [row.client_id, row.id, { ...warning, recordedAt: new Date().toISOString() }])
      : await db.query("update channels set settings=settings-'connectionWarning' where client_id=$1 and id=$2 returning id", [row.client_id, row.id]);
    if (warning && updated.rowCount) await recordAuditLog({ clientId: row.client_id, actorUserId: null, action: "instagram.expiry_warning",
      targetType: "channel", targetId: row.id, metadata: { kind: warning.kind, expiresAt: warning.expiresAt } }, db);
  });
}

/** Owner-facing connection notice for the workspace frame, or null when healthy. */
export async function pilotConnectionNotice(clientId: string): Promise<string | null> {
  if (!privatePilotEnabled()) return null;
  const rows = (await query<Channel>(`select * from channels where client_id=$1 and kind='instagram'
    and settings->>'privatePilot'='true' order by created_at limit 5`, [clientId])).rows;
  if (rows.some(receivesWhileDisconnected))
    return "Instagram is disconnected, so Pronto is not replying. New messages are still saved in Conversations for you to answer in Instagram. Reconnect in Set up Pronto.";
  const warning = rows.map(row => row.status === "disabled" ? undefined : row.settings.connectionWarning as Partial<PilotConnectionWarning> | undefined)
    .find(item => typeof item?.expiresAt === "string");
  return warning ? `Your Instagram connection expires on ${formatDate(warning.expiresAt)}. Reconnect in Set up Pronto to keep replies running.` : null;
}
