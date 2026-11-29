import { pilotMetaConfig } from "@/lib/channels/instagram-unified";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import type { Channel } from "@/lib/types";
import { transaction } from "@/lib/db";
import { requirePrivatePilot } from "@/lib/pilot-policy";
import { decryptChannelCredentials } from "@/lib/channels/credentials";
import { runChannelHealthCheck } from "@/lib/channels/health";
export async function pollConsoleHealth(actor: SessionUser, input: unknown) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw Error("Operator required.");
  const { clientId, id } = z
    .object({ clientId: z.uuid(), id: z.uuid() })
    .parse(input);
  return transaction(async (db) => {
    const lock = await db.query<{ locked: boolean }>(
      "select pg_try_advisory_xact_lock(hashtext('admin-channel-health'),hashtext($1)) locked",
      [id],
    );
    if (!lock.rows[0]?.locked) return { checked: false };
    const result = await db.query<Channel & { recent: boolean }>(
      "select *,last_health_check_at > now()-interval '60 seconds' recent from channels where client_id=$1 and id=$2",
      [clientId, id],
    );
    const channel = result.rows[0];
    if (!channel) throw Error("Account not found.");
    if (channel.recent) return { checked: false };
    const configured = decryptChannelCredentials(channel);
    if (
      configured.settings.privatePilot === true &&
      configured.settings.authMode === "unified_login"
    ) {
      const app = pilotMetaConfig();
      if (app && configured.settings.metaAppId === app.appId)
        configured.settings = {
          ...configured.settings,
          verifyToken: app.verifyToken,
        };
    }
    let health;
    try {
      health = await runChannelHealthCheck(configured);
    } catch {
      health = {
        status: "degraded" as const,
        detail: "Account check unavailable",
        checkedLive: false,
      };
    }
    await db.query(
      "update channels set last_health_status=$3,last_health_check_at=now(),last_health_error=$4 where client_id=$1 and id=$2",
      [
        clientId,
        id,
        health.status,
        health.status === "healthy"
          ? null
          : "Automatic health check needs attention",
      ],
    );
    return { checked: true };
  });
}
