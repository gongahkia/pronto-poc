import { z } from "zod";
import {
  createBoardToken,
  listBoardTokens,
  listPeople,
  revokeBoardToken,
  setTelegramUsername,
} from "@/lib/board/store";
import { boardCaller, boardFailure, boardJson } from "@/lib/board/http";
import { registerTelegramBot } from "@/lib/board/telegram";

// The signed-in operator's own board settings: access tokens, Telegram username
// and bot registration. Browser session only: a token cannot mint more tokens.
export async function GET(request: Request) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    const me = (await listPeople()).find((p) => p.id === actor.userId);
    return boardJson({ tokens: await listBoardTokens(actor.userId), telegramUsername: me?.telegramUsername ?? null });
  } catch (error) {
    return boardFailure(error);
  }
}

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create_token"), name: z.string() }),
  z.object({ action: z.literal("revoke_token"), id: z.uuid() }),
  z.object({ action: z.literal("set_telegram"), username: z.string().nullable() }),
  z.object({ action: z.literal("register_bot") }),
]);

export async function POST(request: Request) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    const body = input.parse(await request.json());
    if (body.action === "create_token") return boardJson(await createBoardToken(actor.userId, body.name), 201);
    if (body.action === "revoke_token") await revokeBoardToken(actor.userId, body.id);
    if (body.action === "set_telegram") await setTelegramUsername(actor.userId, body.username);
    if (body.action === "register_bot") return boardJson(await registerTelegramBot(request));
    return boardJson({ ok: true });
  } catch (error) {
    return boardFailure(error);
  }
}
