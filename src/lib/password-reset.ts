import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { transaction } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { requirePrivatePilot } from "@/lib/pilot-policy";

const LINK_HOURS = 24;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const email = z.email().max(254).transform(value => value.toLowerCase());

/**
 * A one-time link for a business user who forgot their password. The operator
 * must first be sure who is asking, then share the link privately. Operators'
 * own passwords can't be reset this way.
 */
export async function createPasswordResetLink(actor: SessionUser, input: unknown) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw new Error("Operator access is required.");
  const data = z.object({ clientId: z.uuid(), email }).parse(input), token = randomBytes(32).toString("base64url");
  return transaction(async db => {
    const user = (await db.query<{ id: string }>(
      "select id from users where client_id=$1 and lower(email)=$2 and role='client' for update", [data.clientId, data.email])).rows[0];
    if (!user) throw new Error("No one in this business signs in with that email.");
    await db.query("update password_reset_links set revoked_at=now() where client_id=$1 and user_id=$2 and used_at is null and revoked_at is null",
      [data.clientId, user.id]);
    const saved = (await db.query<{ id: string; expires_at: Date }>(
      `insert into password_reset_links(client_id,user_id,token_hash,created_by,expires_at)
       values($1,$2,$3,$4,now()+make_interval(hours => $5::int)) returning id,expires_at`,
      [data.clientId, user.id, digest(token), actor.userId, LINK_HOURS])).rows[0];
    await recordAuditLog({ clientId: data.clientId, actorUserId: actor.userId, action: "auth.password_reset_link_created",
      targetType: "user", targetId: user.id, metadata: { linkId: saved.id, expiresAt: saved.expires_at } }, db);
    return { id: saved.id, expiresAt: saved.expires_at, token };
  });
}

/**
 * Sets a new password from a link and signs the user out everywhere. It doesn't
 * sign them in, so two-step verification still applies at the next sign-in.
 */
export async function resetPasswordWithLink(input: unknown): Promise<void> {
  requirePrivatePilot();
  const data = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), email, password: z.string().min(12).max(128) }).parse(input);
  const passwordHash = await hashPassword(data.password);
  await transaction(async db => {
    const link = (await db.query<{ id: string; client_id: string; user_id: string }>(
      `select l.id,l.client_id,l.user_id from password_reset_links l join users u on u.id=l.user_id and u.client_id=l.client_id
       where l.token_hash=$1 and lower(u.email)=$2 and u.role='client'
         and l.used_at is null and l.revoked_at is null and l.expires_at>now() for update of l,u`, [digest(data.token), data.email])).rows[0];
    if (!link) throw new Error("Reset link is invalid, expired or already used.");
    await db.query("update password_reset_links set used_at=now() where client_id=$1 and id=$2", [link.client_id, link.id]);
    await db.query("update users set password_hash=$2,session_version=session_version+1 where id=$1", [link.user_id, passwordHash]);
    await recordAuditLog({ clientId: link.client_id, actorUserId: link.user_id, action: "auth.password_reset",
      targetType: "user", targetId: link.user_id, metadata: { linkId: link.id, otherSessionsRevoked: true } }, db);
  });
}
