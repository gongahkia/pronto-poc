import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { transaction, type Queryable } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { requirePrivatePilot } from "@/lib/pilot-policy";
import { staffCapabilities } from "@/lib/staff-permissions";
import type { User } from "@/lib/types";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const identity = z.object({ clientId: z.uuid(), email: z.email().max(254).transform(v => v.toLowerCase()),
  name: z.string().trim().min(1).max(100) });

export async function inviteWorkspaceOwner(actor: SessionUser, input: unknown, connection?: Queryable) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw new Error("Operator access is required.");
  const data = identity.parse(input), token = randomBytes(32).toString("base64url");
  const save = async (db: Queryable) => {
    const business = await db.query("select id from clients where id=$1 for update", [data.clientId]);
    if (!business.rowCount) throw new Error("Business not found.");
    if ((await db.query("select id from users where email=$1", [data.email])).rowCount)
      throw new Error("This email already has an account; manage its existing permissions.");
    await db.query("update workspace_invitations set revoked_at=now() where client_id=$1 and email=$2 and accepted_at is null and revoked_at is null", [data.clientId, data.email]);
    const saved = await db.query<{ id: string; expires_at: Date }>(
      `insert into workspace_invitations(client_id,email,name,token_hash,created_by,expires_at)
       values($1,$2,$3,$4,$5,now()+interval '48 hours') returning id,expires_at`,
      [data.clientId, data.email, data.name, digest(token), actor.userId]);
    await recordAuditLog({ clientId: data.clientId, actorUserId: actor.userId,
      action: "workspace.owner_invited", targetType: "invitation", targetId: saved.rows[0].id,
      metadata: { expiresAt: saved.rows[0].expires_at } }, db);
    return { id: saved.rows[0].id, expiresAt: saved.rows[0].expires_at, token };
  };
  return connection ? save(connection) : transaction(save);
}

export async function revokeWorkspaceInvitation(actor: SessionUser, clientId: string, id: string) {
  requirePrivatePilot();
  if (actor.role !== "operator") throw new Error("Operator access is required.");
  z.uuid().parse(clientId); z.uuid().parse(id);
  await transaction(async db => {
    const row = await db.query("update workspace_invitations set revoked_at=now() where client_id=$1 and id=$2 and accepted_at is null returning id", [clientId, id]);
    if (!row.rowCount) throw new Error("Unused invitation not found.");
    await recordAuditLog({ clientId, actorUserId: actor.userId, action: "workspace.invitation_revoked", targetType: "invitation", targetId: id }, db);
  });
}

export async function acceptWorkspaceInvitation(input: unknown): Promise<User> {
  requirePrivatePilot();
  const data = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    email: z.email().max(254).transform(v => v.toLowerCase()), password: z.string().min(12).max(128) }).parse(input);
  const password = await hashPassword(data.password);
  return transaction(async db => {
    const invitation = (await db.query<{ id: string; client_id: string; name: string }>(
      `select id,client_id,name from workspace_invitations where token_hash=$1 and email=$2
       and accepted_at is null and revoked_at is null and expires_at>now() for update`, [digest(data.token), data.email])).rows[0];
    if (!invitation) throw new Error("Invitation is invalid, expired or already used.");
    const existing = await db.query("select id from users where email=$1", [data.email]);
    if (existing.rowCount) throw new Error("This email already has an account.");
    const user = (await db.query<User>(`insert into users(client_id,email,name,role,password_hash)
      values($1,$2,$3,'client',$4) returning *`, [invitation.client_id, data.email, invitation.name, password])).rows[0];
    for (const permission of staffCapabilities) await db.query(`insert into staff_permission_grants(client_id,user_id,permission,granted_by)
      select client_id,$2,$3,created_by from workspace_invitations where client_id=$1 and id=$4`, [invitation.client_id, user.id, permission, invitation.id]);
    await db.query("update workspace_invitations set accepted_at=now() where client_id=$1 and id=$2", [invitation.client_id, invitation.id]);
    await recordAuditLog({ clientId: invitation.client_id, actorUserId: user.id,
      action: "workspace.invitation_accepted", targetType: "invitation", targetId: invitation.id }, db);
    return user;
  });
}
