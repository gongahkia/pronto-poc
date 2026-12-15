import { botToken } from "./env";

// Thin Bot API client. The bot token comes from BOARD_TELEGRAM_BOT_TOKEN and
// is never stored in the database or logged.

export class TelegramError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "TelegramError";
  }
}

export async function callTelegram<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
  const token = botToken();
  if (!token) throw new TelegramError("The board's Telegram bot isn't set up.", 503);
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: T };
  if (!response.ok || !data.ok) throw new TelegramError(`Telegram ${method} failed: ${data.description ?? response.status}`, response.status);
  return data.result as T;
}
