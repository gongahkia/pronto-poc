import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { query } from "@/lib/db";
import { logInfo } from "@/lib/logger";

// The internal team board: kanban cards for the Pronto operators. Every entry
// point (admin page, Telegram bot, JSON API, MCP) goes through these functions
// with an operator actor, so the rules live in one place.

export const BOARD_STATUSES = ["todo", "doing", "done"] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];
export const statusLabel: Record<BoardStatus, string> = { todo: "To do", doing: "Doing", done: "Done" };

export type BoardActor = { userId: string; name: string; via: "web" | "telegram" | "api" | "mcp"; email?: string; admin?: boolean };
export type BoardPerson = { id: string; name: string; email: string; telegramUsername: string | null };
export type BoardCard = {
  id: string;
  number: number;
  title: string;
  description: string;
  status: BoardStatus;
  assignee: { id: string; name: string } | null;
  dueDate: string | null;
  position: number;
  source: string;
  createdAt: string;
  updatedAt: string;
};

export class BoardError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "BoardError";
  }
}

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date.").refine(
  (value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)),
  "Use a real date.",
);
/** A card is referred to by its number (#12, "12") or its id. */
export const cardRef = z.union([z.number().int().positive(), z.string().trim().min(1).max(64)]);
export const newCardInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  status: z.enum(BOARD_STATUSES).optional(),
  assignee: z.string().trim().max(200).nullable().optional(),
  dueDate: dateString.nullable().optional(),
}).strict();
export const cardPatchInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  status: z.enum(BOARD_STATUSES).optional(),
  assignee: z.string().trim().max(200).nullable().optional(),
  dueDate: dateString.nullable().optional(),
  position: z.number().finite().optional(),
}).strict();

type CardRow = {
  id: string; number: number; title: string; description: string; status: BoardStatus;
  assignee_id: string | null; assignee_name: string | null; due_date: string | null;
  position: number; source: string; created_at: Date; updated_at: Date;
};
const CARD_SELECT = `select c.id,c.number,c.title,c.description,c.status,c.assignee_id,u.name assignee_name,
  to_char(c.due_date,'YYYY-MM-DD') due_date,c.position,c.source,c.created_at,c.updated_at
  from board_cards c left join users u on u.id=c.assignee_id`;
const toCard = (row: CardRow): BoardCard => ({
  id: row.id,
  number: row.number,
  title: row.title,
  description: row.description,
  status: row.status,
  assignee: row.assignee_id ? { id: row.assignee_id, name: row.assignee_name ?? "Unknown" } : null,
  dueDate: row.due_date,
  position: Number(row.position),
  source: row.source,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

export async function listPeople(): Promise<BoardPerson[]> {
  const rows = await query<{ id: string; name: string; email: string; telegram_username: string | null }>(
    `select u.id,u.name,u.email,t.telegram_username from users u left join board_telegram_users t on t.user_id=u.id
      where u.role='operator' order by lower(u.name),u.email`,
  );
  return rows.rows.map((r) => ({ id: r.id, name: r.name, email: r.email, telegramUsername: r.telegram_username }));
}

/** Finds an operator from an id, email, Telegram @username or (unique) name. */
export async function resolvePerson(text: string): Promise<BoardPerson> {
  const needle = text.trim().replace(/^@/, "").toLowerCase();
  if (!needle) throw new BoardError("Say who to assign.");
  const people = await listPeople();
  const exact = people.filter(
    (p) => p.id === needle || p.email.toLowerCase() === needle || p.telegramUsername === needle || p.name.toLowerCase() === needle,
  );
  if (exact.length === 1) return exact[0];
  const partial = people.filter((p) => p.name.toLowerCase().split(/\s+/).some((part) => part.startsWith(needle)));
  if (partial.length === 1) return partial[0];
  throw new BoardError(
    partial.length > 1 || exact.length > 1
      ? `“${text}” matches more than one person. Use their email or Telegram username.`
      : `No operator called “${text}”.`,
  );
}

export async function listCards(filter: { status?: BoardStatus; assignee?: string } = {}): Promise<BoardCard[]> {
  const assigneeId = filter.assignee ? (await resolvePerson(filter.assignee)).id : null;
  // Done keeps only the 50 most recent cards so the board stays light.
  const rows = await query<CardRow>(
    `${CARD_SELECT} where c.deleted_at is null and ($1::text is null or c.status=$1) and ($2::uuid is null or c.assignee_id=$2)
       and (c.status<>'done' or c.id in (select id from board_cards where status='done' and deleted_at is null order by updated_at desc limit 50))
     order by case c.status when 'todo' then 0 when 'doing' then 1 else 2 end, c.position, c.number`,
    [filter.status ?? null, assigneeId],
  );
  return rows.rows.map(toCard);
}

async function findCard(ref: z.infer<typeof cardRef>): Promise<CardRow> {
  const text = String(ref).trim().replace(/^#/, "");
  const byNumber = /^\d+$/.test(text);
  if (!byNumber && !z.uuid().safeParse(text).success) throw new BoardError("Refer to a card by its number, like #12.");
  const row = (
    await query<CardRow>(`${CARD_SELECT} where c.deleted_at is null and ${byNumber ? "c.number=$1::int" : "c.id=$1::uuid"}`, [text])
  ).rows[0];
  if (!row) throw new BoardError(`Card ${byNumber ? `#${text}` : text} not found.`, 404);
  return row;
}
export async function getCard(ref: z.infer<typeof cardRef>): Promise<BoardCard> {
  return toCard(await findCard(ref));
}

const endPosition = async (status: BoardStatus) =>
  Number((await query<{ next: number }>(
    "select coalesce(max(position),0)+1 next from board_cards where status=$1 and deleted_at is null", [status],
  )).rows[0].next);

export async function createCard(actor: BoardActor, raw: unknown): Promise<BoardCard> {
  const input = newCardInput.parse(raw);
  const status = input.status ?? "todo";
  const assigneeId = input.assignee ? (await resolvePerson(input.assignee)).id : null;
  const row = (
    await query<{ id: string }>(
      `insert into board_cards(title,description,status,assignee_id,due_date,position,source,created_by)
       values($1,$2,$3,$4,$5::date,$6,$7,$8) returning id`,
      [input.title, input.description?.trim() ?? "", status, assigneeId, input.dueDate ?? null, await endPosition(status), actor.via, actor.userId],
    )
  ).rows[0];
  const card = await getCard(row.id);
  logInfo("board.card_created", { cardNumber: card.number, via: actor.via, actorUserId: actor.userId });
  return card;
}

export async function updateCard(actor: BoardActor, ref: z.infer<typeof cardRef>, raw: unknown): Promise<BoardCard> {
  const patch = cardPatchInput.parse(raw);
  const current = await findCard(ref);
  const sets: string[] = [];
  const values: unknown[] = [current.id];
  const set = (column: string, value: unknown, cast = "") => {
    values.push(value);
    sets.push(`${column}=$${values.length}${cast}`);
  };
  if (patch.title !== undefined) set("title", patch.title);
  if (patch.description !== undefined) set("description", patch.description.trim());
  if (patch.assignee !== undefined) set("assignee_id", patch.assignee ? (await resolvePerson(patch.assignee)).id : null, "::uuid");
  if (patch.dueDate !== undefined) set("due_date", patch.dueDate, "::date");
  if (patch.status !== undefined && patch.status !== current.status) {
    set("status", patch.status);
    if (patch.position === undefined) set("position", await endPosition(patch.status));
  }
  if (patch.position !== undefined) set("position", patch.position);
  if (sets.length) {
    await query(`update board_cards set ${sets.join(",")},updated_at=now() where id=$1`, values);
    logInfo("board.card_updated", { cardNumber: current.number, via: actor.via, actorUserId: actor.userId, fields: Object.keys(patch) });
  }
  return getCard(current.id);
}

export async function deleteCard(actor: BoardActor, ref: z.infer<typeof cardRef>): Promise<BoardCard> {
  const current = await findCard(ref);
  await query("update board_cards set deleted_at=now(),updated_at=now() where id=$1", [current.id]);
  logInfo("board.card_deleted", { cardNumber: current.number, via: actor.via, actorUserId: actor.userId });
  return toCard(current);
}

// Personal access tokens for agents. The token is shown once; only its hash is stored.
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export async function createBoardToken(userId: string, name: string, options: { admin?: boolean } = {}): Promise<{ id: string; token: string }> {
  const label = z.string().trim().min(1).max(60).parse(name);
  const active = await query("select id from board_tokens where user_id=$1 and revoked_at is null", [userId]);
  if ((active.rowCount ?? 0) >= 10) throw new BoardError("Revoke an old token first (10 at most).");
  const token = `pbt_${randomBytes(24).toString("base64url")}`;
  const row = (await query<{ id: string }>(
    "insert into board_tokens(user_id,name,token_hash,admin) values($1,$2,$3,$4) returning id", [userId, label, hashToken(token), options.admin === true],
  )).rows[0];
  logInfo("board.token_created", { actorUserId: userId, tokenId: row.id, admin: options.admin === true });
  return { id: row.id, token };
}
export async function listBoardTokens(userId: string) {
  return (await query<{ id: string; name: string; admin: boolean; created_at: Date; last_used_at: Date | null }>(
    "select id,name,admin,created_at,last_used_at from board_tokens where user_id=$1 and revoked_at is null order by created_at desc", [userId],
  )).rows;
}
export async function revokeBoardToken(userId: string, id: string) {
  z.uuid().parse(id);
  await query("update board_tokens set revoked_at=now() where user_id=$1 and id=$2 and revoked_at is null", [userId, id]);
  logInfo("board.token_revoked", { actorUserId: userId, tokenId: id });
}
/** The operator behind a token, or null. Tokens stop working if the user stops being an operator. */
export async function boardActorForToken(token: string, via: "api" | "mcp"): Promise<BoardActor | null> {
  if (!/^pbt_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = (await query<{ id: string; name: string; email: string; admin: boolean }>(
    `update board_tokens t set last_used_at=now() from users u
      where t.token_hash=$1 and t.revoked_at is null and u.id=t.user_id and u.role='operator' returning u.id,u.name,u.email,t.admin`,
    [hashToken(token)],
  )).rows[0];
  return row ? { userId: row.id, name: row.name, email: row.email, admin: row.admin, via } : null;
}

/** A one-time code an operator sends to the bot (/start CODE) to link their Telegram account. */
export async function createTelegramLinkCode(userId: string) {
  const code = randomBytes(9).toString("base64url").replace(/[-_]/g, "x");
  await query("delete from board_telegram_links where user_id=$1 and (used_at is not null or expires_at < now())", [userId]);
  await query(
    "insert into board_telegram_links(code_hash,user_id,expires_at) values($1,$2,now()+interval '30 minutes')",
    [hashToken(code), userId],
  );
  return code;
}

/** Uses a link code: links that Telegram account to the code's operator. */
export async function redeemTelegramLinkCode(code: string, telegram: { id: number; username?: string }) {
  if (!/^[A-Za-z0-9]{8,32}$/.test(code)) return null;
  const row = (await query<{ id: string; name: string }>(
    `update board_telegram_links l set used_at=now() from users u
      where l.code_hash=$1 and l.used_at is null and l.expires_at > now() and u.id=l.user_id and u.role='operator'
      returning u.id,u.name`,
    [hashToken(code)],
  )).rows[0];
  if (!row) return null;
  const username = telegram.username && /^[a-z0-9_]{5,32}$/i.test(telegram.username) ? telegram.username.toLowerCase() : null;
  await query("delete from board_telegram_users where (telegram_user_id=$1 or telegram_username=$2) and user_id<>$3", [telegram.id, username, row.id]);
  await query(
    `insert into board_telegram_users(user_id,telegram_user_id,telegram_username) values($1,$2,$3)
     on conflict(user_id) do update set telegram_user_id=excluded.telegram_user_id,
       telegram_username=excluded.telegram_username,updated_at=now()`,
    [row.id, telegram.id, username],
  );
  logInfo("board.telegram_linked", { userId: row.id });
  return { userId: row.id, name: row.name, via: "telegram" } satisfies BoardActor;
}

export async function unlinkTelegram(userId: string) {
  await query("delete from board_telegram_users where user_id=$1", [userId]);
}

/** The operator behind a Telegram sender, by Telegram user id. */
export async function operatorForTelegram(telegramUserId: number | undefined): Promise<BoardActor | null> {
  if (!telegramUserId) return null;
  const row = (await query<{ id: string; name: string }>(
    `select u.id,u.name from board_telegram_users t join users u on u.id=t.user_id
      where t.telegram_user_id=$1 and u.role='operator'`, [telegramUserId],
  )).rows[0];
  return row ? { userId: row.id, name: row.name, via: "telegram" } : null;
}

export async function telegramLinkFor(userId: string) {
  const row = (await query<{ telegram_user_id: string | null; telegram_username: string | null }>(
    "select telegram_user_id,telegram_username from board_telegram_users where user_id=$1", [userId],
  )).rows[0];
  return row?.telegram_user_id ? { username: row.telegram_username } : null;
}
