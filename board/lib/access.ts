import { query } from "./db";
import { logWarn } from "./log";
import { callTelegram, TelegramError } from "./telegram-api";
import type { BoardActor, BoardPerson } from "./store";

// Who may use the board: members of the team's Telegram group (chosen with
// /setup CODE). Leaving the group removes access within the hour.

const RECHECK_MS = 60 * 60 * 1000;
const GRACE_MS = 24 * 60 * 60 * 1000;

export type BoardSettings = { botUsername: string | null; chatId: string | null; chatTitle: string | null };

export async function boardSettings(): Promise<BoardSettings> {
  const row = (await query<{ bot_username: string | null; chat_id: string | null; chat_title: string | null }>(
    "select bot_username,chat_id,chat_title from board_settings where id=1",
  )).rows[0];
  return { botUsername: row?.bot_username ?? null, chatId: row?.chat_id ?? null, chatTitle: row?.chat_title ?? null };
}

/** Asks Telegram whether this user is in the team group. Throws if Telegram can't say. */
export async function isGroupMember(telegramUserId: number): Promise<boolean> {
  const { chatId } = await boardSettings();
  if (!chatId) return false;
  try {
    const member = await callTelegram<{ status: string; is_member?: boolean }>("getChatMember", { chat_id: chatId, user_id: telegramUserId });
    return ["creator", "administrator", "member"].includes(member.status) || (member.status === "restricted" && member.is_member === true);
  } catch (error) {
    // 400: Telegram doesn't know this user in the chat. Anything else is an outage.
    if (error instanceof TelegramError && error.status === 400) return false;
    throw error;
  }
}

/** Records that a person was just seen in the group (e.g. they wrote there). */
export async function markMember(personId: string) {
  await query("update board_people set member_checked_at=now() where id=$1", [personId]);
}

/**
 * The person, if they're still in the team group. Membership is rechecked
 * with Telegram at most hourly; if Telegram is unreachable, a check from the
 * last day still counts.
 */
export async function activePerson(personId: string, now = Date.now()): Promise<BoardPerson | null> {
  const row = (await query<{ id: string; name: string; telegram_user_id: string | null; telegram_username: string | null; member_checked_at: Date | null }>(
    "select id,name,telegram_user_id,telegram_username,member_checked_at from board_people where id=$1", [personId],
  )).rows[0];
  if (!row?.telegram_user_id) return null;
  const person = { id: row.id, name: row.name, telegramUsername: row.telegram_username };
  const age = row.member_checked_at ? now - new Date(row.member_checked_at).getTime() : Infinity;
  if (age < RECHECK_MS) return person;
  let member: boolean;
  try {
    member = await isGroupMember(Number(row.telegram_user_id));
  } catch (error) {
    logWarn("board.membership_check_failed", { personId, error });
    member = age < GRACE_MS;
    return member ? person : null;
  }
  if (!member) {
    await query("update board_people set member_checked_at=null where id=$1", [personId]);
    return null;
  }
  await markMember(personId);
  return person;
}

export const actorFor = (person: BoardPerson, via: BoardActor["via"]): BoardActor => ({ personId: person.id, name: person.name, via });
