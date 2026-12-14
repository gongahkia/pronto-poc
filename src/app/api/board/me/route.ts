import { z } from "zod";
import {
  createBoardToken,
  createTelegramLinkCode,
  listBoardTokens,
  revokeBoardToken,
  telegramLinkFor,
  unlinkTelegram,
} from "@/lib/board/store";
import { boardCaller, boardFailure, boardJson } from "@/lib/board/http";
import { connectTelegramBot, disconnectTelegramBot, resetTelegramChat, telegramStatus } from "@/lib/board/telegram";

// The signed-in operator's own board settings: access tokens, Telegram link
// and bot connection. Browser session only: a token cannot mint more tokens.
export async function GET(request: Request) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    return boardJson({
      tokens: await listBoardTokens(actor.userId),
      telegram: await telegramStatus(),
      telegramLink: await telegramLinkFor(actor.userId),
    });
  } catch (error) {
    return boardFailure(error);
  }
}

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create_token"), name: z.string(), admin: z.boolean().optional() }),
  z.object({ action: z.literal("revoke_token"), id: z.uuid() }),
  z.object({ action: z.literal("connect_bot"), token: z.string().max(100) }),
  z.object({ action: z.literal("disconnect_bot") }),
  z.object({ action: z.literal("reset_chat") }),
  z.object({ action: z.literal("link_code") }),
  z.object({ action: z.literal("unlink_telegram") }),
]);

export async function POST(request: Request) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    const body = input.parse(await request.json());
    if (body.action === "create_token") return boardJson(await createBoardToken(actor.userId, body.name, { admin: body.admin === true }), 201);
    if (body.action === "revoke_token") await revokeBoardToken(actor.userId, body.id);
    if (body.action === "connect_bot") return boardJson(await connectTelegramBot(request, actor.userId, body.token));
    if (body.action === "disconnect_bot") await disconnectTelegramBot();
    if (body.action === "reset_chat") await resetTelegramChat();
    if (body.action === "unlink_telegram") await unlinkTelegram(actor.userId);
    if (body.action === "link_code") {
      const status = await telegramStatus();
      if (!status) return boardJson({ error: "Connect the bot first." }, 409);
      const code = await createTelegramLinkCode(actor.userId);
      return boardJson({
        code,
        privateLink: `https://t.me/${status.botUsername}?start=${code}`,
        groupLink: `https://t.me/${status.botUsername}?startgroup=${code}`,
      });
    }
    return boardJson({ ok: true });
  } catch (error) {
    return boardFailure(error);
  }
}
