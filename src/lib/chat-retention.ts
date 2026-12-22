import { z } from "zod";
import { recordAuditLog } from "@/lib/audit";
import type { SessionUser } from "@/lib/auth";
import { query, transaction, type Queryable } from "@/lib/db";
import { retentionDays } from "@/lib/privacy-erase";
import { hasStaffCapability } from "@/lib/staff-permissions";

// How long a business keeps customer chats. The business chooses its own
// period; Pronto's operators can see and set it for them, and can lock it.
// The hourly sweep in privacy-erase does the deleting, which can't be undone.

export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 730;

export class ChatRetentionError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); this.name = "ChatRetentionError"; }
}

export type ChatRetention = {
  /** False when automatic deletion is switched off for the whole deployment. */
  active: boolean;
  days: number | null; usesDefault: boolean; defaultDays: number | null;
  minDays: number; maxDays: number; lockedByPronto: boolean; changedAt: Date | null;
};

export async function getChatRetention(clientId: string, db: Queryable = { query }): Promise<ChatRetention> {
  const row = (await db.query<{ days: number | null; locked_by_operator: boolean; updated_at: Date }>(
    "select days,locked_by_operator,updated_at from chat_retention_settings where client_id=$1", [clientId])).rows[0];
  const defaultDays = retentionDays();
  return { active: defaultDays !== null, days: row?.days ?? defaultDays, usesDefault: !row?.days, defaultDays,
    minDays: MIN_RETENTION_DAYS, maxDays: MAX_RETENTION_DAYS, lockedByPronto: row?.locked_by_operator ?? false,
    changedAt: row?.updated_at ?? null };
}

const input = z.object({
  /** null goes back to Pronto's default. */
  days: z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS).nullable(),
  locked: z.boolean().optional(),
}).strict();

export async function setChatRetention(actor: SessionUser, clientId: string, value: unknown): Promise<ChatRetention> {
  const parsed = input.safeParse(value);
  if (!parsed.success)
    throw new ChatRetentionError(`Choose between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days.`);
  const { days, locked } = parsed.data;
  const operator = actor.role === "operator";
  return transaction(async (db) => {
    if (!await hasStaffCapability(actor, clientId, "escalation.policy.manage", db))
      throw new ChatRetentionError("Your account can't change how long chats are kept.", 403);
    if (locked !== undefined && !operator) throw new ChatRetentionError("Only Pronto can lock this setting.", 403);
    if (!(await db.query("select 1 from clients where id=$1 for update", [clientId])).rowCount)
      throw new ChatRetentionError("Business not found.", 404);
    const before = await getChatRetention(clientId, db);
    if (before.lockedByPronto && !operator)
      throw new ChatRetentionError("Pronto has set this for your business. Contact us to change it.", 403);
    await db.query(`insert into chat_retention_settings(client_id,days,locked_by_operator,updated_by) values($1,$2,$3,$4)
      on conflict(client_id) do update set days=$2,locked_by_operator=$3,updated_by=$4,updated_at=now()`,
      [clientId, days, locked ?? before.lockedByPronto, actor.userId]);
    const after = await getChatRetention(clientId, db);
    await recordAuditLog({ clientId, actorUserId: actor.userId, action: "chat_retention.changed", targetType: "client", targetId: clientId,
      metadata: { from: before.days, to: after.days, usesDefault: after.usesDefault, locked: after.lockedByPronto } }, db);
    return after;
  });
}
