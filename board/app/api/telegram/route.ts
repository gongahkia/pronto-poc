import { NextResponse } from "next/server";
import { handleTelegramUpdate, telegramWebhookAuthorized, type TelegramUpdate } from "../../../lib/telegram";

// Telegram webhook. Telegram sends the secret we registered in
// X-Telegram-Bot-Api-Secret-Token; anything else is refused.
export async function POST(request: Request) {
  if (!telegramWebhookAuthorized(request)) return new NextResponse(null, { status: 401 });
  const update = (await request.json().catch(() => null)) as TelegramUpdate | null;
  if (update) await handleTelegramUpdate(update);
  return NextResponse.json({ ok: true });
}
