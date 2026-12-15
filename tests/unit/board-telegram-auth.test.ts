// @vitest-environment node
import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyInitData, verifyLoginWidget } from "../../board/lib/telegram-auth";
import { decodeSession, encodeSession } from "../../board/lib/session";
import { parseTask, telegramWebhookAuthorized, webhookSecret } from "../../board/lib/telegram";

// The board app signs people in with Telegram (Login Widget in a browser,
// initData in a Mini App). Signatures here are made the way Telegram makes them.
const BOT = "123456:fixture-bot-token-not-real-aaaaaaaaaaaa";
const now = Date.UTC(2026, 11, 15, 8, 0, 0);
const authDate = Math.floor(now / 1000) - 60;
const check = (fields: Record<string, string>) =>
  Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");

function widgetData(fields: Record<string, string>) {
  const secret = createHash("sha256").update(BOT).digest();
  return { ...fields, hash: createHmac("sha256", secret).update(check(fields)).digest("hex") };
}
function initData(fields: Record<string, string>) {
  const secret = createHmac("sha256", "WebAppData").update(BOT).digest();
  const params = new URLSearchParams(fields);
  params.set("hash", createHmac("sha256", secret).update(check(fields)).digest("hex"));
  return params.toString();
}

describe("board sign-in with Telegram", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts Login Widget data signed with the bot token, and nothing else", () => {
    const data = widgetData({ id: "42", first_name: "Sample", username: "sample_person", auth_date: String(authDate) });
    expect(verifyLoginWidget(data, BOT, now)).toEqual({ id: 42, first_name: "Sample", last_name: undefined, username: "sample_person" });
    expect(verifyLoginWidget({ ...data, id: "43" }, BOT, now)).toBeNull(); // tampered
    expect(verifyLoginWidget(data, "999:other-bot-token-xxxxxxxxxxxxxxxxxxxxxx", now)).toBeNull();
    expect(verifyLoginWidget(data, BOT, now + 2 * 86_400_000)).toBeNull(); // stale
  });

  it("accepts Mini App initData signed with the bot token, and nothing else", () => {
    const user = JSON.stringify({ id: 7, first_name: "Mini", username: "mini_app_user" });
    const data = initData({ user, auth_date: String(authDate), query_id: "AAE-fixture", signature: "sig" });
    expect(verifyInitData(data, BOT, now)).toMatchObject({ id: 7, first_name: "Mini", username: "mini_app_user" });
    expect(verifyInitData(data.replace("Mini", "Mallory"), BOT, now)).toBeNull();
    expect(verifyInitData(data, "999:other-bot-token-xxxxxxxxxxxxxxxxxxxxxx", now)).toBeNull();
    expect(verifyInitData("user=%7B%7D&hash=00", BOT, now)).toBeNull();
  });

  it("signs session cookies and refuses tampered or expired ones", () => {
    vi.stubEnv("BOARD_SESSION_SECRET", "fixture-session-secret-with-more-than-32-chars");
    const cookie = encodeSession("person-1", now);
    expect(decodeSession(cookie, now)).toBe("person-1");
    expect(decodeSession(cookie.replace(/^./, "x"), now)).toBeNull();
    expect(decodeSession(cookie, now + 31 * 86_400_000)).toBeNull();
    expect(decodeSession(undefined, now)).toBeNull();
  });

  it("only takes webhooks that carry the derived secret", () => {
    vi.stubEnv("BOARD_SESSION_SECRET", "fixture-session-secret-with-more-than-32-chars");
    const request = (secret?: string) =>
      new Request("https://board.example.test/api/telegram", { method: "POST", headers: secret ? { "x-telegram-bot-api-secret-token": secret } : {} });
    expect(telegramWebhookAuthorized(request(webhookSecret()))).toBe(true);
    expect(telegramWebhookAuthorized(request("wrong"))).toBe(false);
    expect(telegramWebhookAuthorized(request())).toBe(false);
  });

  it("reads /task lines", () => {
    expect(parseTask("Ship the board @keith_fixture due 2026-12-24 | MCP and bot")).toEqual({
      title: "Ship the board", assignee: "keith_fixture", dueDate: "2026-12-24", description: "MCP and bot",
    });
  });
});
