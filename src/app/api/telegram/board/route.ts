import { NextResponse } from "next/server";
import { enterTenantContext } from "@/lib/tenant-context";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { handleTelegramUpdate, telegramWebhookAuthorized, type TelegramUpdate } from "@/lib/board/telegram";

// Telegram webhook for the team board bot. Telegram sends the secret we
// registered in X-Telegram-Bot-Api-Secret-Token; anything else is refused.
export async function POST(request: Request) {
  if (!privatePilotEnabled()) return new NextResponse(null, { status: 404 });
  if (!telegramWebhookAuthorized(request)) return new NextResponse(null, { status: 401 });
  const update = (await request.json().catch(() => null)) as TelegramUpdate | null;
  enterTenantContext({ role: "operator", clientId: null });
  // Answer within the webhook: replies are a few small queries plus one sendMessage.
  if (update) await handleTelegramUpdate(update);
  return NextResponse.json({ ok: true });
}
