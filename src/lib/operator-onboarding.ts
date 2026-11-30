import { createHash } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { transaction } from "@/lib/db";
import { requirePrivatePilot } from "@/lib/pilot-policy";
import { createClient } from "@/lib/create-client";
import { configurePrivatePilot } from "@/lib/private-pilot";
import { inviteWorkspaceOwner } from "@/lib/workspace-invitations";
import { initializeSelfServe } from "@/lib/self-serve/store";
import { recordAuditLog } from "@/lib/audit";
const schema = z.object({
  requestId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  ownerName: z.string().trim().min(1).max(100),
  ownerEmail: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase()),
  dailyCallLimit: z.number().int().min(1).max(10000).default(100),
  dailyTokenLimit: z.number().int().min(1000).max(100000000).default(100000),
});
export async function onboardBusiness(actor: SessionUser, input: unknown) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw Error("Operator required.");
  const data = schema.parse(input);
  const { requestId, ...details } = data;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(details))
    .digest("hex");
  return transaction(async (db) => {
    // serialize retries before checking the request's deterministic business id.
    await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      "onboard:" + requestId,
    ]);
    const existing = await db.query("select id from clients where id=$1", [
      requestId,
    ]);
    if (existing.rowCount) {
      const prior = await db.query(
        "select id from audit_logs where client_id=$1 and action='workspace.onboarded' and metadata->>'fingerprint'=$2",
        [requestId, fingerprint],
      );
      if (!prior.rowCount)
        throw Error(
          "These setup details differ from the original request. Check the business before retrying.",
        );
    } else {
      const form = new FormData();
      form.set("name", data.name);
      if (!/[a-z0-9]/i.test(data.name)) form.set("slug", `business-${requestId}`);
      await createClient(actor, form, db, requestId);
      await configurePrivatePilot(
        actor,
        {
          clientId: requestId,
          dailyCallLimit: data.dailyCallLimit,
          dailyTokenLimit: data.dailyTokenLimit,
        },
        db,
      );
      await initializeSelfServe(requestId, actor.userId, db);
      await recordAuditLog(
        {
          clientId: requestId,
          actorUserId: actor.userId,
          action: "workspace.onboarded",
          targetType: "client",
          targetId: requestId,
          metadata: { fingerprint },
        },
        db,
      );
    }
    const invitation = await inviteWorkspaceOwner(
      actor,
      { clientId: requestId, name: data.ownerName, email: data.ownerEmail },
      db,
    );
    return { clientId: requestId, invitation };
  });
}
