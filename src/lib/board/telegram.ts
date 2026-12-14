import { timingSafeEqual } from "node:crypto";
import { appBaseUrl } from "@/lib/env";
import { logInfo, logWarn } from "@/lib/logger";
import {
  BOARD_STATUSES,
  BoardError,
  createCard,
  getCard,
  listCards,
  operatorForTelegram,
  statusLabel,
  updateCard,
  type BoardCard,
  type BoardStatus,
} from "./store";

// The team board's Telegram bot. It answers slash commands in one group chat
// (TELEGRAM_BOARD_CHAT_ID) and acts as the operator whose Telegram username
// sent the command. Configure TELEGRAM_BOARD_BOT_TOKEN and
// TELEGRAM_BOARD_WEBHOOK_SECRET, then press "Connect bot" on /admin/security.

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
  "/chatid  show this chat's id (for setup)",
].join("\n");

type TelegramMessage = {
  message_id: number;
  text?: string;
  chat: { id: number; type: string };
  from?: { id: number; username?: string; is_bot?: boolean };
};
export type TelegramUpdate = { update_id: number; message?: TelegramMessage };

const botToken = () => process.env.TELEGRAM_BOARD_BOT_TOKEN?.trim() || null;
const allowedChat = () => process.env.TELEGRAM_BOARD_CHAT_ID?.trim() || null;

export function telegramWebhookAuthorized(request: Request): boolean {
  const secret = process.env.TELEGRAM_BOARD_WEBHOOK_SECRET?.trim();
  const given = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!secret || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

async function telegram(method: string, body: Record<string, unknown>) {
  const token = botToken();
  if (!token) throw new BoardError("Set TELEGRAM_BOARD_BOT_TOKEN first.");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };
  if (!response.ok || !data.ok) throw new BoardError(`Telegram ${method} failed: ${data.description ?? response.status}`, 502);
  return data.result;
}

/** Points Telegram at our webhook and registers the slash-command menu. */
export async function registerTelegramBot(request: Request) {
  const secret = process.env.TELEGRAM_BOARD_WEBHOOK_SECRET?.trim();
  if (!secret || secret.length < 16 || !/^[A-Za-z0-9_-]+$/.test(secret))
    throw new BoardError("Set TELEGRAM_BOARD_WEBHOOK_SECRET (16+ letters, numbers, _ or -) first.");
  const base = process.env.APP_BASE_URL ? appBaseUrl() : new URL(request.url).origin;
  const url = new URL("/api/telegram/board", base).toString();
  if (!url.startsWith("https://")) throw new BoardError("Telegram needs an https address; set APP_BASE_URL.");
  await telegram("setWebhook", { url, secret_token: secret, allowed_updates: ["message"], drop_pending_updates: true });
  await telegram("setMyCommands", { commands: TELEGRAM_COMMANDS });
  logInfo("board.telegram_registered", { url });
  return { webhookUrl: url, commands: TELEGRAM_COMMANDS.length, chatConfigured: Boolean(allowedChat()) };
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
  if (command === "chatid") return `This chat's id is ${message.chat.id}. Set TELEGRAM_BOARD_CHAT_ID to it.`;
  if (command === "help" || command === "start") return HELP;
  if (!TELEGRAM_COMMANDS.some((c) => c.command === command)) return null;
  const actor = await operatorForTelegram(message.from?.username);
  if (!actor)
    return `I don't know @${message.from?.username ?? "you"} yet. Add your Telegram username under Security in the admin first.`;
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

/** Handles one Telegram update from the webhook. Never throws. */
export async function handleTelegramUpdate(update: TelegramUpdate) {
  const message = update.message;
  if (!message?.text || message.from?.is_bot || !message.text.startsWith("/")) return;
  const chat = allowedChat();
  const isChatId = /^\/chatid(@\w+)?$/i.test(message.text.trim());
  if (chat && String(message.chat.id) !== chat) return; // only our group
  if (!chat && !isChatId) return; // until configured, only /chatid answers
  try {
    const reply = await boardCommand(message);
    if (reply)
      await telegram("sendMessage", {
        chat_id: message.chat.id,
        text: reply.slice(0, 4000),
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
        link_preview_options: { is_disabled: true },
      });
  } catch (error) {
    logWarn("board.telegram_failed", { updateId: update.update_id, error });
  }
}
