import { NextResponse } from "next/server";
import { z } from "zod";
import { botToken } from "../../../lib/env";
import { activePerson } from "../../../lib/access";
import { boardFailure, boardJson, sameOrigin } from "../../../lib/http";
import { logInfo } from "../../../lib/log";
import { encodeSession, SESSION_COOKIE, sessionCookieOptions } from "../../../lib/session";
import { upsertTelegramPerson } from "../../../lib/store";
import { verifyInitData, verifyLoginWidget } from "../../../lib/telegram-auth";

// POST {initData} from a Telegram Mini App, or {widget} from the Telegram
// Login Widget in a browser. Signs in members of the team group.
// DELETE signs out.
const body = z.union([
  z.object({ initData: z.string().min(1).max(4096) }),
  z.object({ widget: z.record(z.string(), z.union([z.string(), z.number()])) }),
]);

export async function POST(request: Request) {
  if (!sameOrigin(request)) return boardJson({ error: "Cross-site request refused." }, 403);
  const token = botToken();
  if (!token) return boardJson({ error: "The board's Telegram bot isn't set up yet." }, 503);
  try {
    const input = body.parse(await request.json());
    const user = "initData" in input ? verifyInitData(input.initData, token) : verifyLoginWidget(input.widget, token);
    if (!user) return boardJson({ error: "Telegram sign-in didn't check out. Try again." }, 401);
    const person = await upsertTelegramPerson(user);
    if (!(await activePerson(person.id))) return boardJson({ error: "The board is for members of the team's Telegram group." }, 403);
    logInfo("board.signed_in", { personId: person.id, via: "initData" in input ? "mini_app" : "widget" });
    const response = boardJson({ person });
    response.cookies.set(SESSION_COOKIE, encodeSession(person.id), sessionCookieOptions());
    return response;
  } catch (error) {
    return boardFailure(error);
  }
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return boardJson({ error: "Cross-site request refused." }, 403);
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
  return response;
}
