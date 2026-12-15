import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { query } from "./db";
import { logInfo } from "./log";

// Cards, people and agent tokens. Every entry point (web page, Telegram bot,
// JSON API, MCP) goes through these functions with an actor, so the rules
// live in one place.

export const BOARD_STATUSES = ["todo", "doing", "done"] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];
export const statusLabel: Record<BoardStatus, string> = { todo: "To do", doing: "Doing", done: "Done" };

export type BoardActor = { personId: string; name: string; via: "web" | "telegram" | "api" | "mcp" };
export type BoardPerson = { id: string; name: string; telegramUsername: string | null };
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
const CARD_SELECT = `select c.id,c.number,c.title,c.description,c.status,c.assignee_id,p.name assignee_name,
  to_char(c.due_date,'YYYY-MM-DD') due_date,c.position,c.source,c.created_at,c.updated_at
  from board_cards c left join board_people p on p.id=c.assignee_id`;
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

export type TelegramUser = { id: number; first_name?: string; last_name?: string; username?: string };

const cleanUsername = (username?: string) =>
  username && /^[a-z0-9_]{5,32}$/i.test(username) ? username.toLowerCase() : null;

/** Adds or refreshes the person behind a Telegram account. */
export async function upsertTelegramPerson(user: TelegramUser): Promise<BoardPerson> {
  const username = cleanUsername(user.username);
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim().slice(0, 100) || username || "Telegram user";
  // A username moves with its owner: free it from anyone else first.
  if (username) await query("update board_people set telegram_username=null where telegram_username=$1 and telegram_user_id is distinct from $2", [username, user.id]);
  const row = (await query<{ id: string; name: string; telegram_username: string | null }>(
    `insert into board_people(name,telegram_user_id,telegram_username) values($1,$2,$3)
     on conflict(telegram_user_id) do update set name=excluded.name,telegram_username=excluded.telegram_username,updated_at=now()
     returning id,name,telegram_username`,
    [name, user.id, username],
  )).rows[0];
  return { id: row.id, name: row.name, telegramUsername: row.telegram_username };
}

export async function listPeople(): Promise<BoardPerson[]> {
  const rows = await query<{ id: string; name: string; telegram_username: string | null }>(
    "select id,name,telegram_username from board_people order by lower(name)",
  );
  return rows.rows.map((r) => ({ id: r.id, name: r.name, telegramUsername: r.telegram_username }));
}

/** Finds a person from an id, Telegram @username or (unique) name. */
export async function resolvePerson(text: string): Promise<BoardPerson> {
  const needle = text.trim().replace(/^@/, "").toLowerCase();
  if (!needle) throw new BoardError("Say who to assign.");
  const people = await listPeople();
  const exact = people.filter((p) => p.id === needle || p.telegramUsername === needle || p.name.toLowerCase() === needle);
  if (exact.length === 1) return exact[0];
  const partial = people.filter((p) => p.name.toLowerCase().split(/\s+/).some((part) => part.startsWith(needle)));
  if (partial.length === 1) return partial[0];
  throw new BoardError(
    partial.length > 1 || exact.length > 1
      ? `“${text}” matches more than one person. Use their Telegram username.`
      : `No one called “${text}” on the board yet. They join by using the bot or signing in once.`,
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
      [input.title, input.description?.trim() ?? "", status, assigneeId, input.dueDate ?? null, await endPosition(status), actor.via, actor.personId],
    )
  ).rows[0];
  const card = await getCard(row.id);
  logInfo("board.card_created", { cardNumber: card.number, via: actor.via, personId: actor.personId });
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
    logInfo("board.card_updated", { cardNumber: current.number, via: actor.via, personId: actor.personId, fields: Object.keys(patch) });
  }
  return getCard(current.id);
}

export async function deleteCard(actor: BoardActor, ref: z.infer<typeof cardRef>): Promise<BoardCard> {
  const current = await findCard(ref);
  await query("update board_cards set deleted_at=now(),updated_at=now() where id=$1", [current.id]);
  logInfo("board.card_deleted", { cardNumber: current.number, via: actor.via, personId: actor.personId });
  return toCard(current);
}

// Personal access tokens for agents. The token is shown once; only its hash is stored.
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export async function createBoardToken(personId: string, name: string): Promise<{ id: string; token: string }> {
  const label = z.string().trim().min(1).max(60).parse(name);
  const active = await query("select id from board_tokens where person_id=$1 and revoked_at is null", [personId]);
  if ((active.rowCount ?? 0) >= 10) throw new BoardError("Revoke an old key first (10 at most).");
  const token = `pbk_${randomBytes(24).toString("base64url")}`;
  const row = (await query<{ id: string }>(
    "insert into board_tokens(person_id,name,token_hash) values($1,$2,$3) returning id", [personId, label, hashToken(token)],
  )).rows[0];
  logInfo("board.token_created", { personId, tokenId: row.id });
  return { id: row.id, token };
}
export async function listBoardTokens(personId: string) {
  return (await query<{ id: string; name: string; created_at: Date; last_used_at: Date | null }>(
    "select id,name,created_at,last_used_at from board_tokens where person_id=$1 and revoked_at is null order by created_at desc", [personId],
  )).rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}
export async function revokeBoardToken(personId: string, id: string) {
  z.uuid().parse(id);
  await query("update board_tokens set revoked_at=now() where person_id=$1 and id=$2 and revoked_at is null", [personId, id]);
  logInfo("board.token_revoked", { personId, tokenId: id });
}
/** The person id behind a token, or null. */
export async function personForToken(token: string): Promise<string | null> {
  if (!/^pbk_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = (await query<{ person_id: string }>(
    "update board_tokens set last_used_at=now() where token_hash=$1 and revoked_at is null returning person_id",
    [hashToken(token)],
  )).rows[0];
  return row?.person_id ?? null;
}
