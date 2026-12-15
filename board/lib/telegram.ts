import { createHmac, timingSafeEqual } from "node:crypto";
import { query } from "./db";
import { optionalEnv, publicUrl, sessionSecret } from "./env";
import { logInfo, logWarn } from "./log";
import { activePerson, boardSettings, markMember } from "./access";
import { callTelegram } from "./telegram-api";
import {
  BOARD_STATUSES,
  BoardError,
  createCard,
  getCard,
  listCards,
  statusLabel,
  updateCard,
  upsertTelegramPerson,
  type BoardActor,
  type BoardCard,
  type BoardStatus,
} from "./store";

// The board's Telegram bot. Commands work in the team group and in a private
// chat with the bot, for members of the team group only. The team group is
// chosen once by sending /setup CODE there (CODE is BOARD_SETUP_CODE).

export const TELEGRAM_COMMANDS = [
  { command: "task", description: "Add a card: /task Title @who due 2026-12-20 | details" },
  { command: "mine", description: "Your open cards" },
  { command: "board", description: "Open cards by column" },
  { command: "card", description: "Show a card: /card 12" },
  { command: "assign", description: "Assign a card: /assign 12 @who" },
  { command: "due", description: "Set a due date: /due 12 2026-12-20 (or none)" },
  { command: "move", description: "Move a card: /move 12 doing" },
  { command: "done", description: "Mark a card done: /done 12" },
  { command: "help", description: "How to use the board bot" },
];

const HELP = [
  "Team board commands:",
  "/task Title @who due 2026-12-20 | details  (only the title is required)",
  "/mine  your open cards",
  "/board  open cards by column",
  "/card 12  show card #12",
  "/assign 12 @who   /due 12 2026-12-20   /move 12 doing   /done 12",
].join("\n");

type TelegramMessage = {
  message_id: number;
  text?: string;
  chat: { id: number; type: string; title?: string };
  from?: { id: number; username?: string; first_name?: string; last_name?: string; is_bot?: boolean };
  migrate_to_chat_id?: number;
};
export type TelegramUpdate = { update_id: number; message?: TelegramMessage };

/** Sent by Telegram in X-Telegram-Bot-Api-Secret-Token; derived, so it needs no setting of its own. */
export const webhookSecret = () => createHmac("sha256", sessionSecret()).update("telegram-webhook").digest("base64url");

export function telegramWebhookAuthorized(request: Request): boolean {
  const given = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") ?? "");
  let expected: Buffer;
  try {
    expected = Buffer.from(webhookSecret());
  } catch {
    return false; // not configured: nothing can be authorised
  }
  return given.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

const line = (c: BoardCard) =>
  `#${c.number} ${c.title}${c.assignee ? ` · ${c.assignee.name}` : ""}${c.dueDate ? ` · due ${c.dueDate}` : ""}`;

export function parseTask(text: string) {
  const [head, ...rest] = text.split("|");
  let title = head;
  let assignee: string | undefined;
  let dueDate: string | undefined;
  title = title.replace(/(^|\s)@([A-Za-z0-9_]{2,32})\b/, (_m, space: string, who: string) => {
    assignee = who;
    return space;
  });
  title = title.replace(/(^|\s)due[:\s]+(\d{4}-\d{2}-\d{2})\b/i, (_m, space: string, date: string) => {
    dueDate = date;
    return space;
  });
  return { title: title.replace(/\s+/g, " ").trim(), description: rest.join("|").trim() || undefined, assignee, dueDate };
}

/** Runs one board command for a member and returns the reply text (or null to stay quiet). */
export async function boardCommand(actor: BoardActor, command: string, args: string): Promise<string | null> {
  const [first, ...more] = args.split(/\s+/);
  const ref = first?.replace(/^#/, "");
  try {
    switch (command) {
      case "task": {
        const task = parseTask(args);
        if (!task.title) return "Give the card a title: /task Fix the login page @keith";
        return `Added ${line(await createCard(actor, task))}`;
      }
      case "mine": {
        const cards = (await listCards({ assignee: actor.personId })).filter((c) => c.status !== "done");
        return cards.length ? `Your open cards:\n${cards.map((c) => `${statusLabel[c.status]}: ${line(c)}`).join("\n")}` : "You have no open cards.";
      }
      case "board": {
        const cards = await listCards();
        const column = (status: BoardStatus) => {
          const items = cards.filter((c) => c.status === status);
          return `${statusLabel[status]} (${items.length})\n${items.slice(0, 15).map(line).join("\n") || "—"}`;
        };
        return `${column("todo")}\n\n${column("doing")}\n\n${publicUrl()}`;
      }
      case "card": {
        const card = await getCard(ref ?? "");
        return `${line(card)}\n${statusLabel[card.status]}${card.description ? `\n\n${card.description}` : ""}`;
      }
      case "assign": {
        if (!ref || !more[0]) return "Use /assign 12 @who (or /assign 12 none).";
        const who = more[0].toLowerCase() === "none" ? null : more.join(" ");
        return `Updated ${line(await updateCard(actor, ref, { assignee: who }))}`;
      }
      case "due": {
        if (!ref || !more[0]) return "Use /due 12 2026-12-20 (or /due 12 none).";
        const date = more[0].toLowerCase() === "none" ? null : more[0];
        return `Updated ${line(await updateCard(actor, ref, { dueDate: date }))}`;
      }
      case "move": {
        const status = more[0]?.toLowerCase();
        if (!ref || !BOARD_STATUSES.includes(status as BoardStatus)) return "Use /move 12 todo, doing or done.";
        const card = await updateCard(actor, ref, { status });
        return `Moved to ${statusLabel[card.status]}: ${line(card)}`;
      }
      case "done": {
        if (!ref) return "Use /done 12.";
        return `Done: ${line(await updateCard(actor, ref, { status: "done" }))}`;
      }
    }
  } catch (error) {
    if (error instanceof BoardError) return error.message;
    if (error instanceof Error && error.name === "ZodError") return "That didn't look right. Try /help.";
    throw error;
  }
  return null;
}

type Reply = { text: string; openBoard?: boolean };

async function respond(message: TelegramMessage): Promise<Reply | null> {
  const match = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(message.text?.trim() ?? "");
  if (!match || !message.from || message.from.is_bot) return null;
  const command = match[1].toLowerCase();
  const args = (match[2] ?? "").trim();
  const isGroup = message.chat.type === "group" || message.chat.type === "supergroup";
  const settings = await boardSettings();

  if (command === "setup") {
    const code = optionalEnv("BOARD_SETUP_CODE");
    if (!isGroup) return { text: "Send /setup CODE in the team's group chat." };
    if (!code || args !== code) return { text: "That setup code isn't right." };
    await query(
      `insert into board_settings(id,chat_id,chat_title) values(1,$1,$2)
       on conflict(id) do update set chat_id=excluded.chat_id,chat_title=excluded.chat_title,updated_at=now()`,
      [message.chat.id, message.chat.title ?? null],
    );
    const person = await upsertTelegramPerson(message.from);
    await markMember(person.id);
    logInfo("board.telegram_chat_set", { chatId: message.chat.id });
    return { text: "This group is now the team board's group. Everyone in it can use the board. Try /help." };
  }

  const inTeamGroup = settings.chatId === String(message.chat.id);
  if (isGroup && !inTeamGroup) return null; // other groups: stay quiet
  if (command === "start" || command === "help") return { text: HELP, openBoard: !isGroup };
  if (!TELEGRAM_COMMANDS.some((c) => c.command === command)) return null;

  const person = await upsertTelegramPerson(message.from);
  if (inTeamGroup) await markMember(person.id);
  const active = inTeamGroup ? person : await activePerson(person.id);
  if (!active) return { text: "The board is for members of the team's Telegram group." };
  const text = await boardCommand({ personId: active.id, name: active.name, via: "telegram" }, command, args);
  return text ? { text } : null;
}

/** Claims an update id once; a redelivery of the same update returns false. */
async function claimUpdate(updateId: number) {
  const claimed = await query("insert into board_telegram_updates(update_id) values($1) on conflict do nothing", [updateId]);
  if (updateId % 50 === 0) await query("delete from board_telegram_updates where received_at < now() - interval '3 days'");
  return (claimed.rowCount ?? 0) > 0;
}

/** Handles one Telegram update from the webhook, once per update id. Never throws. */
export async function handleTelegramUpdate(update: TelegramUpdate) {
  const message = update.message;
  if (!message) return;
  try {
    if (!(await claimUpdate(update.update_id))) return;
    const settings = await boardSettings();
    if (message.migrate_to_chat_id && settings.chatId === String(message.chat.id)) {
      await query("update board_settings set chat_id=$1,updated_at=now() where id=1", [message.migrate_to_chat_id]);
      return;
    }
    if (!message.text?.startsWith("/")) return;
    const reply = await respond(message);
    if (!reply) return;
    const url = publicUrl();
    await callTelegram("sendMessage", {
      chat_id: message.chat.id,
      text: reply.text.slice(0, 4000),
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
      // Mini App buttons only work in private chats.
      ...(reply.openBoard && url.startsWith("https://")
        ? { reply_markup: { inline_keyboard: [[{ text: "Open the board", web_app: { url } }]] } }
        : {}),
    });
  } catch (error) {
    logWarn("board.telegram_failed", { updateId: update.update_id, error });
  }
}

/**
 * Run at server start: records the bot's username (for the sign-in button),
 * points Telegram at our webhook, and sets the command list and the private
 * chat menu button that opens the board as a Mini App. Safe to repeat.
 */
export async function setUpTelegram() {
  if (!optionalEnv("BOARD_TELEGRAM_BOT_TOKEN")) {
    logWarn("board.telegram_not_configured", {});
    return;
  }
  const me = await callTelegram<{ username?: string }>("getMe", {});
  await query(
    `insert into board_settings(id,bot_username) values(1,$1)
     on conflict(id) do update set bot_username=excluded.bot_username,updated_at=now()`,
    [me.username ?? null],
  );
  const url = publicUrl();
  if (!url.startsWith("https://")) {
    logInfo("board.telegram_webhook_skipped", { reason: "not https" });
    return;
  }
  // Keep pending updates: the one that woke a sleeping server must still be handled.
  await callTelegram("setWebhook", { url: `${url}/api/telegram`, secret_token: webhookSecret(), allowed_updates: ["message"], drop_pending_updates: false });
  await callTelegram("setMyCommands", { commands: TELEGRAM_COMMANDS });
  await callTelegram("setChatMenuButton", { menu_button: { type: "web_app", text: "Board", web_app: { url } } });
  logInfo("board.telegram_ready", { bot: me.username });
}
