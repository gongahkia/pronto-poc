import { z } from "zod";
import { recordAuditLog } from "@/lib/audit";
import { revokeUserSessions, type SessionUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { requireRecentOperatorMfa } from "@/lib/mfa";

const revokeInput = z.object({
  email: z.email().max(254).transform((value) => value.trim().toLowerCase()),
  reason: z.string().trim().min(3).max(300),
  mfaCode: z.string().trim().max(16).optional(),
});

/**
 * Operator action: sign another user (business staff or operator) out of every device.
 * Requires a fresh authenticator code and is audited against the target's business.
 */
export async function revokeSessionsAsOperator(actor: SessionUser, input: unknown): Promise<{ revoked: true; userId: string }> {
  if (actor.role !== "operator") throw new Error("Operator access is required.");
  const data = revokeInput.parse(input);
  await requireRecentOperatorMfa(actor, data.mfaCode);
  const target = (await query<{ id: string; client_id: string | null; role: string }>(
    "select id, client_id, role from users where email = $1", [data.email])).rows[0];
  if (!target) throw new Error("No account uses that email.");
  await revokeUserSessions(target.id);
  await recordAuditLog({
    clientId: target.client_id, actorUserId: actor.userId, action: "auth.sessions_revoked_by_operator",
    targetType: "user", targetId: target.id, metadata: { targetRole: target.role, reason: data.reason },
  });
  return { revoked: true, userId: target.id };
}
