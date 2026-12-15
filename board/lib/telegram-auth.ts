import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { TelegramUser } from "./store";

// Checks the two signed identities Telegram hands a web page:
// - the Login Widget's data, in a normal browser;
// - a Mini App's initData, when the board is opened inside Telegram.
// Both are signed with the bot token, so only our bot's users pass.
// See https://core.telegram.org/widgets/login and
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

const MAX_AGE_SECONDS = 24 * 60 * 60;

function sameHex(a: string, b: string) {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === 32 && left.length === right.length && timingSafeEqual(left, right);
}

const checkString = (entries: [string, string][]) =>
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");

const fresh = (authDate: unknown, now: number) => {
  const seconds = Number(authDate);
  return Number.isFinite(seconds) && seconds > 0 && now / 1000 - seconds < MAX_AGE_SECONDS && seconds - now / 1000 < 300;
};

function asUser(value: unknown): TelegramUser | null {
  if (!value || typeof value !== "object") return null;
  const user = value as Record<string, unknown>;
  const id = Number(user.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const text = (key: string) => (typeof user[key] === "string" ? (user[key] as string) : undefined);
  return { id, first_name: text("first_name"), last_name: text("last_name"), username: text("username") };
}

/** Login Widget data: hash = HMAC-SHA256(check string, SHA256(bot token)). */
export function verifyLoginWidget(data: Record<string, unknown>, token: string, now = Date.now()): TelegramUser | null {
  const hash = typeof data.hash === "string" ? data.hash : "";
  const entries = Object.entries(data)
    .filter(([key, value]) => key !== "hash" && value !== undefined && value !== null)
    .map(([key, value]) => [key, String(value)] as [string, string]);
  const secret = createHash("sha256").update(token).digest();
  const expected = createHmac("sha256", secret).update(checkString(entries)).digest("hex");
  if (!sameHex(hash, expected) || !fresh(data.auth_date, now)) return null;
  return asUser(data);
}

/** Mini App initData: hash = HMAC-SHA256(check string, HMAC-SHA256("WebAppData", bot token)). */
export function verifyInitData(initData: string, token: string, now = Date.now()): TelegramUser | null {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash") ?? "";
  const entries = [...params.entries()].filter(([key]) => key !== "hash");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const expected = createHmac("sha256", secret).update(checkString(entries)).digest("hex");
  if (!sameHex(hash, expected) || !fresh(params.get("auth_date"), now)) return null;
  try {
    return asUser(JSON.parse(params.get("user") ?? "null"));
  } catch {
    return null;
  }
}
