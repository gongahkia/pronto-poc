import { assertPilotActivation, pilotExecutionProfile } from "@/lib/private-pilot";
import { recordAuditLog } from "@/lib/audit";
import type { SessionUser } from "@/lib/auth";
import { decryptChannelCredentials } from "@/lib/channels/credentials";
import { isInstagramTokenExpired } from "@/lib/channels/instagram";
import { InstagramConnectionError } from "@/lib/channels/instagram-connection-result";
import { pilotMetaConfig } from "@/lib/channels/instagram-unified";
import { requireStaffCapability } from "@/lib/staff-permissions";
import { createStagingInstagramTest } from "@/lib/channels/instagram-staging-test";
import { transaction } from "@/lib/db";
import { assertChannelActivationEvidence, assertConfigurationApproved, assertOnboardingReadyForChannelActivation } from "@/lib/managed-approvals";
import type { Channel } from "@/lib/types";

export async function activateCustomerChannel(input: {
  actor: SessionUser; clientId: string; channelId: string; revision: string; stagingTester?: string;
}): Promise<void> {
  if (input.actor.role !== "operator") throw new Error("Pronto operator access is required.");
  await transaction(async (db) => {
    const row = await db.query<Channel & { updated_at: Date; last_health_status: string | null }>(
      "select * from channels where id = $1 and client_id = $2 for update",
      [input.channelId, input.clientId]);
    const channel = row.rows[0];
    if (!channel) throw new Error("Channel not found for this business.");
    if (channel.status === "active") throw new Error("Channel is already active.");
    const revision = new Date(channel.updated_at).toISOString();
    if (revision !== input.revision) throw new Error("Channel changed; review current settings before activation.");
    if (channel.last_health_status !== "healthy" || !channel.last_health_check_at)
      throw new Error("A successful current channel health check is required.");
    const stagingTest = input.stagingTester === undefined ? undefined : createStagingInstagramTest(channel, input.stagingTester);
    await assertPilotActivation(db, input.clientId, channel.settings);
    const credentials = decryptChannelCredentials(channel).credentials;
    const localOnly = channel.kind === "email" && credentials.provider === "local_smtp" &&
      process.env.PRONTO_LOCAL_EMAIL_ENABLED === "1" && process.env.NODE_ENV !== "production";
    if (credentials.provider === "local_smtp" && !localOnly) throw new Error("Local SMTP is restricted to the sandbox.");
    await assertConfigurationApproved(db, input.clientId, "channel", input.channelId, revision);
    await assertChannelActivationEvidence(db, input.clientId, input.channelId, revision, localOnly, !stagingTest);
    await assertOnboardingReadyForChannelActivation(db, input.clientId);
    await db.query("update channels set status='active', settings=settings || $3::jsonb, updated_at=now() where id=$1 and client_id=$2",
      [input.channelId, input.clientId, stagingTest ? { stagingTest } : {}]);
    await recordAuditLog({ clientId: input.clientId, actorUserId: input.actor.userId,
      action: "channel.activated_by_operator", targetType: "channel", targetId: input.channelId,
      metadata: { approvedRevision: revision, localOnly, ...(stagingTest && { stagingTest }) } }, db);
  }, { isolationLevel: "serializable", retries: 2 });
}

/** A connection must have been confirmed with Meta this recently to be switched on. */
const FRESH_CHECK_MS = 10 * 60_000;

/**
 * Switches on an Instagram account its owner has just connected, without an
 * operator. Connecting is the owner's approval. Meta's sign-in has already
 * proved the account is theirs, granted messaging and confirmed message
 * delivery; this checks that is all still current. Nothing is sent: replies
 * stay off until the owner starts them. Unlike operator activation it records
 * no test-message evidence, because no message has been exchanged yet.
 */
export async function activateConnectedInstagram(input: { actor: SessionUser; clientId: string; channelId: string }): Promise<void> {
  const { actor, clientId, channelId } = input;
  if (actor.role !== "client" || actor.clientId !== clientId) throw new Error("Only this business can switch on its own account.");
  await transaction(async (db) => {
    await requireStaffCapability(actor, clientId, "channel.activate", db);
    const channel = (await db.query<Channel & { last_health_status: string | null }>(
      "select * from channels where id = $1 and client_id = $2 for update", [channelId, clientId])).rows[0];
    if (!channel) throw new Error("Channel not found for this business.");
    if (channel.status === "active") return;
    if (channel.status !== "draft" || channel.kind !== "instagram" || channel.settings.privatePilot !== true ||
        channel.settings.authMode !== "unified_login") throw new InstagramConnectionError("not_ready", "This channel can't be switched on automatically.");
    const checkedAt = channel.last_health_check_at ? new Date(channel.last_health_check_at).getTime() : 0;
    if (channel.settings.connectionState !== "connected" || channel.last_health_status !== "healthy" || Date.now() - checkedAt > FRESH_CHECK_MS)
      throw new InstagramConnectionError("message_delivery");
    const opened = decryptChannelCredentials(channel), appId = pilotMetaConfig()?.appId;
    if (typeof opened.credentials.accessToken !== "string" || !appId || opened.credentials.appId !== appId ||
        !channel.external_id || opened.credentials.igUserId !== channel.external_id || isInstagramTokenExpired(opened))
      throw new InstagramConnectionError("not_ready", "The saved Instagram connection is not usable.");
    // Staging only ever answers one named tester, so it needs one from an earlier operator activation.
    let stagingTest: ReturnType<typeof createStagingInstagramTest> | undefined;
    if (process.env.PRONTO_ENVIRONMENT === "staging") {
      const tester = await db.query<{ username: string | null }>(
        `select metadata->'stagingTest'->>'username' username from audit_logs where client_id = $1 and target_id = $2
           and action = 'channel.activated_by_operator' order by created_at desc limit 1`, [clientId, channelId]);
      if (!tester.rows[0]?.username) throw new InstagramConnectionError("not_ready", "Staging needs an operator to name the tester first.");
      stagingTest = createStagingInstagramTest(channel, tester.rows[0].username);
    }
    if (!await pilotExecutionProfile(clientId)) throw new InstagramConnectionError("not_ready", "Replies are not configured for this workspace.");
    try { await assertPilotActivation(db, clientId, channel.settings); }
    catch (error) { throw new InstagramConnectionError("rules_not_ready", error instanceof Error ? error.message : undefined); }
    await db.query("update channels set status = 'active', settings = settings || $3::jsonb, updated_at = now() where id = $1 and client_id = $2",
      [channelId, clientId, { activation: "automatic", ...(stagingTest && { stagingTest }) }]);
    await recordAuditLog({ clientId, actorUserId: actor.userId, action: "channel.activated_automatically", targetType: "channel", targetId: channelId,
      metadata: { checks: ["ownership", "permissions", "message_delivery", "rules"], ...(stagingTest && { stagingTest }) } }, db);
  }, { isolationLevel: "serializable", retries: 2 });
}
