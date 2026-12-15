import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { publicUrl, sessionSecret } from "./env";
import { activePerson } from "./access";
import type { BoardPerson } from "./store";

// A signed cookie holding the person id and an expiry. It's SameSite=None and
// Partitioned on https so it also works when Telegram Web shows the board in
// an iframe; writes are guarded by an Origin check instead (see http.ts).

export const SESSION_COOKIE = "board_session";
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const sign = (payload: string) => createHmac("sha256", sessionSecret()).update(payload).digest("base64url");

export function encodeSession(personId: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ p: personId, e: Math.floor(now / 1000) + MAX_AGE_SECONDS })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function decodeSession(value: string | undefined, now = Date.now()): string | null {
  const [payload, signature] = (value ?? "").split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { p?: unknown; e?: unknown };
    if (typeof data.p !== "string" || typeof data.e !== "number" || data.e * 1000 < now) return null;
    return data.p;
  } catch {
    return null;
  }
}

export function sessionCookieOptions() {
  const secure = publicUrl().startsWith("https://");
  return {
    httpOnly: true,
    path: "/",
    maxAge: MAX_AGE_SECONDS,
    secure,
    sameSite: secure ? ("none" as const) : ("lax" as const),
    partitioned: secure,
  };
}

/** The signed-in person, if their session is valid and they're still in the team group. */
export async function sessionPerson(): Promise<BoardPerson | null> {
  const personId = decodeSession((await cookies()).get(SESSION_COOKIE)?.value);
  return personId ? activePerson(personId) : null;
}
