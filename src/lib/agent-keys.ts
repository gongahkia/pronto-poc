import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { query } from "@/lib/db";
import { logInfo } from "@/lib/logger";

// Operator agent keys: let an agent (Claude Code, Codex...) act as its
// operator in the admin, through the ops MCP server (/api/operator/mcp) and
// the admin API routes. The key is shown once; only its hash is stored.
// (The team board is a separate app with its own keys; see board/.)

export class AgentKeyError extends Error {
  name = "AgentKeyError";
}

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export async function createAgentKey(userId: string, name: string): Promise<{ id: string; token: string }> {
  const label = z.string().trim().min(1).max(60).parse(name);
  const active = await query("select id from operator_agent_keys where user_id=$1 and revoked_at is null", [userId]);
  if ((active.rowCount ?? 0) >= 10) throw new AgentKeyError("Revoke an old key first (10 at most).");
  const token = `pbt_${randomBytes(24).toString("base64url")}`;
  const row = (await query<{ id: string }>(
    "insert into operator_agent_keys(user_id,name,token_hash) values($1,$2,$3) returning id", [userId, label, hashKey(token)],
  )).rows[0];
  logInfo("agent_key.created", { actorUserId: userId, keyId: row.id });
  return { id: row.id, token };
}

export async function listAgentKeys(userId: string) {
  return (await query<{ id: string; name: string; created_at: Date; last_used_at: Date | null }>(
    "select id,name,created_at,last_used_at from operator_agent_keys where user_id=$1 and revoked_at is null order by created_at desc", [userId],
  )).rows;
}

export async function revokeAgentKey(userId: string, id: string) {
  z.uuid().parse(id);
  await query("update operator_agent_keys set revoked_at=now() where user_id=$1 and id=$2 and revoked_at is null", [userId, id]);
  logInfo("agent_key.revoked", { actorUserId: userId, keyId: id });
}

/** The operator behind a key, or null. Keys stop working if the user stops being an operator. */
export async function operatorForAgentKey(token: string): Promise<{ userId: string; name: string; email: string } | null> {
  if (!/^pbt_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = (await query<{ id: string; name: string; email: string }>(
    `update operator_agent_keys k set last_used_at=now() from users u
      where k.token_hash=$1 and k.revoked_at is null and u.id=k.user_id and u.role='operator' returning u.id,u.name,u.email`,
    [hashKey(token)],
  )).rows[0];
  return row ? { userId: row.id, name: row.name, email: row.email } : null;
}
