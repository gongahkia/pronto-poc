import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { query } from "@/lib/db";
import { appBaseUrl } from "@/lib/env";
import { openSecret, sealSecret } from "@/lib/secret-envelope";
import { logInfo, logWarn } from "@/lib/logger";
import {
  BOARD_STATUSES,
  BoardError,
  createCard,
  getCard,
  listCards,
  operatorForTelegram,
  redeemTelegramLinkCode,
  statusLabel,
  updateCard,
  type BoardCard,
  type BoardStatus,
} from "./store";

// The team board's Telegram bot. An operator pastes the BotFather token on
// /admin/security; we store it sealed, register the webhook with a fresh
// secret (kept only as a hash) and the command menu. Operators link their
// Telegram account with a one-time code (/start CODE); the first code sent
// from a group makes that group the board chat. Commands then work in that
// group, or in a private chat with the bot, for linked operators only.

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
  from?: { id: number; username?: string; is_bot?: boolean };
  migrate_to_chat_id?: number;
};
export type TelegramUpdate = { update_id: number; message?: TelegramMessage };

type TelegramConfig = { token: string; botUsername: string; secretHash: string; chatId: string | null; chatTitle: string | null };
const SEAL_BINDING = "board:telegram";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export async function telegramConfig(): Promise<TelegramConfig | null> {
  const row = (await query<{
    bot_token_ciphertext: string; bot_token_nonce: string; bot_token_tag: string;
    bot_username: string; webhook_secret_hash: string; chat_id: string | null; chat_title: string | null;
  }>("select * from board_telegram_config where id=1")).rows[0];
  if (!row) return null;
  const token = openSecret(
    { ciphertext: row.bot_token_ciphertext, nonce: row.bot_token_nonce, tag: row.bot_token_tag }, SEAL_BINDING,
  ).toString("utf8");
  return { token, botUsername: row.bot_username, secretHash: row.webhook_secret_hash, chatId: row.chat_id, chatTitle: row.chat_title };
}

/** What the Security page shows: never the token. */
export async function telegramStatus() {
  const row = (await query<{ bot_username: string; chat_id: string | null; chat_title: string | null }>(
    "select bot_username,chat_id,chat_title from board_telegram_config where id=1",
  )).rows[0];
  return row ? { botUsername: row.bot_username, chatSet: Boolean(row.chat_id), chatTitle: row.chat_title } : null;
}

export async function telegramWebhookAuthorized(request: Request): Promise<boolean> {
  const given = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!given) return false;
  const row = (await query<{ webhook_secret_hash: string }>("select webhook_secret_hash from board_telegram_config where id=1")).rows[0];
  if (!row) return false;
  const a = Buffer.from(sha256(given));
  const b = Buffer.from(row.webhook_secret_hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function callTelegram(token: string, method: string, body: Record<string, unknown>) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };
  if (!response.ok || !data.ok) {
    if (response.status === 401 || response.status === 404) throw new BoardError("Telegram didn't accept that bot token.");
    throw new BoardError(`Telegram ${method} failed: ${data.description ?? response.status}`, 502);
  }
  return data.result;
}

/**
 * Connects a bot from its BotFather token: checks it, points Telegram at our
 * webhook with a new secret, registers the command menu and stores the token sealed.
 */
export async function connectTelegramBot(request: Request, userId: string, rawToken: string) {
  const token = rawToken.trim();
  if (!/^\d{5,15}:[A-Za-z0-9_-]{30,50}$/.test(token)) throw new BoardError("That doesn't look like a BotFather token (123456:ABC…).");
  const base = process.env.APP_BASE_URL ? appBaseUrl() : new URL(request.url).origin;
  const url = new URL("/api/telegram/board", base).toString();
  if (!url.startsWith("https://")) throw new BoardError("Telegram needs this app on an https address.");
  const me = (await callTelegram(token, "getMe", {})) as { username?: string; is_bot?: boolean };
  if (!me.username) throw new BoardError("Telegram didn't accept that bot token.");
  const secret = randomBytes(32).toString("base64url");
  await callTelegram(token, "setWebhook", { url, secret_token: secret, allowed_updates: ["message"], drop_pending_updates: true });
  await callTelegram(token, "setMyCommands", { commands: TELEGRAM_COMMANDS });
  const sealed = sealSecret(token, SEAL_BINDING);
  await query(
    `insert into board_telegram_config(id,bot_token_ciphertext,bot_token_nonce,bot_token_tag,bot_username,webhook_secret_hash,connected_by)
     values(1,$1,$2,$3,$4,$5,$6)
     on conflict(id) do update set bot_token_ciphertext=excluded.bot_token_ciphertext,bot_token_nonce=excluded.bot_token_nonce,
       bot_token_tag=excluded.bot_token_tag,webhook_secret_hash=excluded.webhook_secret_hash,connected_by=excluded.connected_by,
       chat_id=case when board_telegram_config.bot_username=excluded.bot_username then board_telegram_config.chat_id end,
       chat_title=case when board_telegram_config.bot_username=excluded.bot_username then board_telegram_config.chat_title end,
       bot_username=excluded.bot_username,updated_at=now()`,
    [sealed.ciphertext, sealed.nonce, sealed.tag, me.username, sha256(secret), userId],
  );
  logInfo("board.telegram_connected", { bot: me.username, url });
  return { botUsername: me.username };
}

export async function disconnectTelegramBot() {
  const config = await telegramConfig().catch(() => null);
  if (config) await callTelegram(config.token, "deleteWebhook", {}).catch(() => undefined);
  await query("delete from board_telegram_config where id=1");
  logInfo("board.telegram_disconnected", {});
}

/** Lets the next /start link from a group choose the board chat again. */
export async function resetTelegramChat() {
  await query("update board_telegram_config set chat_id=null,chat_title=null,updated_at=now() where id=1");
}

const line = (c: BoardCard) =>
  `#${c.number} ${c.title}${c.assignee ? ` · ${c.assignee.name}` : ""}${c.dueDate ? ` · due ${c.dueDate}` : ""}`;
const boardLink = () => `${appBaseUrl().replace(/\/$/, "")}/admin/board`;

function parseTask(text: string) {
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

/** Runs one command and returns the bot's reply text (or null to stay quiet). */
export async function boardCommand(message: TelegramMessage): Promise<string | null> {
  const text = message.text?.trim() ?? "";
  const match = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return null;
  const command = match[1].toLowerCase();
  const args = (match[2] ?? "").trim();
  if (command === "help" || command === "start") return HELP;
  if (!TELEGRAM_COMMANDS.some((c) => c.command === command)) return null;
  const actor = await operatorForTelegram(message.from?.id);
  if (!actor) return "I don't know you yet. In the Pronto admin, open Security and press Link my Telegram.";
  const [first, ...more] = args.split(/\s+/);
  const ref = first?.replace(/^#/, "");
  try {
    switch (command) {
      case "task": {
        const task = parseTask(args);
        if (!task.title) return "Give the card a title: /task Fix the login page @keith";
        const card = await createCard(actor, task);
        return `Added ${line(card)}`;
      }
      case "mine": {
        const cards = (await listCards({ assignee: actor.userId })).filter((c) => c.status !== "done");
        return cards.length ? `Your open cards:\n${cards.map((c) => `${statusLabel[c.status]}: ${line(c)}`).join("\n")}` : "You have no open cards.";
      }
      case "board": {
        const cards = await listCards();
        const column = (status: BoardStatus) => {
          const items = cards.filter((c) => c.status === status);
          return `${statusLabel[status]} (${items.length})\n${items.slice(0, 15).map(line).join("\n") || "—"}`;
        };
        return `${column("todo")}\n\n${column("doing")}\n\n${boardLink()}`;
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

const LINK = /^\/(?:start|link)(?:@\w+)?\s+([A-Za-z0-9]{8,32})\s*$/i;

async function respond(message: TelegramMessage, config: TelegramConfig): Promise<string | null> {
  const text = message.text?.trim() ?? "";
  const isGroup = message.chat.type === "group" || message.chat.type === "supergroup";
  const link = LINK.exec(text);
  if (link) {
    if (!message.from) return null;
    const actor = await redeemTelegramLinkCode(link[1], message.from);
    if (!actor) return "That link didn't work; it may have expired. Make a new one under Security in the Pronto admin.";
    let note = "";
    if (isGroup && !config.chatId) {
      await query("update board_telegram_config set chat_id=$1,chat_title=$2,updated_at=now() where id=1", [message.chat.id, message.chat.title ?? null]);
      logInfo("board.telegram_chat_set", { chatId: message.chat.id });
      note = " This group is now the team board chat.";
    } else if (isGroup && config.chatId !== String(message.chat.id)) {
      note = " The board already uses another group, so I'll only answer there and in private.";
    }
    return `Linked ${actor.name}.${note} Try /help.`;
  }
  const inBoardChat = config.chatId === String(message.chat.id);
  if (!inBoardChat && message.chat.type !== "private") return null;
  return boardCommand(message);
}

/** Claims an update id once; a redelivery of the same update returns false. */
async function claimUpdate(botUsername: string, updateId: number) {
  const claimed = await query(
    "insert into board_telegram_updates (bot_username,update_id) values ($1,$2) on conflict do nothing",
    [botUsername, updateId],
  );
  if (updateId % 50 === 0) await query("delete from board_telegram_updates where received_at < now() - interval '3 days'");
  return (claimed.rowCount ?? 0) > 0;
}

/** Handles one Telegram update from the webhook, once per update id. Never throws. */
export async function handleTelegramUpdate(update: TelegramUpdate) {
  const message = update.message;
  if (!message) return;
  try {
    const config = await telegramConfig();
    if (!config) return;
    if (!(await claimUpdate(config.botUsername, update.update_id))) return;
    if (message.migrate_to_chat_id && config.chatId === String(message.chat.id)) {
      await query("update board_telegram_config set chat_id=$1,updated_at=now() where id=1", [message.migrate_to_chat_id]);
      return;
    }
    if (!message.text?.startsWith("/") || message.from?.is_bot) return;
    const reply = await respond(message, config);
    if (reply)
      await callTelegram(config.token, "sendMessage", {
        chat_id: message.chat.id,
        text: reply.slice(0, 4000),
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
        link_preview_options: { is_disabled: true },
      });
  } catch (error) {
    logWarn("board.telegram_failed", { updateId: update.update_id, error });
  }
}
