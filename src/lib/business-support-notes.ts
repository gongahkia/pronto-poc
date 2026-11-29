import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { query, transaction, type Queryable } from "@/lib/db";
import { requirePrivatePilot } from "@/lib/pilot-policy";
import { requireStaffCapability } from "@/lib/staff-permissions";
import { recordAuditLog } from "@/lib/audit";
export async function supportNotes(
  clientId: string,
  conversationId: string,
  db: Queryable = { query },
) {
  z.uuid().parse(clientId);
  z.uuid().parse(conversationId);
  return (
    await db.query<{
      id: string;
      body: string;
      author_name: string | null;
      created_at: Date;
    }>(
      `select n.id,n.body,u.name author_name,n.created_at from business_support_notes n left join users u on u.id=n.author_user_id and u.client_id=n.client_id where n.client_id=$1 and n.conversation_id=$2 order by n.created_at desc,n.id desc limit 50`,
      [clientId, conversationId],
    )
  ).rows.reverse();
}
export async function addSupportNote(
  actor: SessionUser,
  conversationId: string,
  body: unknown,
) {
  requirePrivatePilot();
  if (actor.role !== "client" || !actor.clientId)
    throw Error("Business account required.");
  z.uuid().parse(conversationId);
  const text = z.string().trim().min(1).max(2000).parse(body);
  const clientId = actor.clientId;
  return transaction(async (db) => {
    await requireStaffCapability(actor, clientId, "conversation.respond", db);
    const conversation = await db.query(
      "select id from conversations where client_id=$1 and id=$2 for share",
      [clientId, conversationId],
    );
    if (!conversation.rowCount) throw Error("Conversation not found.");
    const result = await db.query<{ id: string }>(
      "insert into business_support_notes(client_id,conversation_id,author_user_id,body) values($1,$2,$3,$4) returning id",
      [clientId, conversationId, actor.userId, text],
    );
    await recordAuditLog(
      {
        clientId,
        actorUserId: actor.userId,
        action: "support.note_added",
        targetType: "conversation",
        targetId: conversationId,
        metadata: { noteId: result.rows[0].id },
      },
      db,
    );
    return result.rows[0];
  });
}
