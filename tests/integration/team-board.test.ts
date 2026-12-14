import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import {
  boardActorForToken,
  createBoardToken,
  createCard,
  deleteCard,
  listCards,
  createTelegramLinkCode,
  redeemTelegramLinkCode,
  revokeBoardToken,
  updateCard,
  type BoardActor,
} from "@/lib/board/store";
import { handleBoardMcp } from "@/lib/board/mcp";
import { boardCommand, connectTelegramBot, handleTelegramUpdate, telegramStatus, telegramWebhookAuthorized } from "@/lib/board/telegram";

const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
dbDescribe("team board", () => {
  let gabe: string, keith: string, gabeName: string, keithName: string;
  let actor: BoardActor;
  const tag = randomUUID().slice(0, 8);
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    gabe = randomUUID();
    keith = randomUUID();
    gabeName = `Gabe ${tag}`;
    keithName = `Keith ${tag}`;
    await getPool().query(
      `insert into users(id,email,name,role,password_hash) values
        ($1,$5,$3,'operator','!'),($2,$6,$4,'operator','!')`,
      [gabe, keith, gabeName, keithName, `${gabe}@ops.invalid`, `${keith}@ops.invalid`],
    );
    actor = { userId: gabe, name: gabeName, via: "web" };
  });
  afterEach(async () => {
    await getPool().query("delete from board_cards where created_by = any($1::uuid[]) or assignee_id = any($1::uuid[])", [[gabe, keith]]);
    await getPool().query("delete from board_telegram_config");
    await getPool().query("delete from board_telegram_updates");
    await getPool().query("delete from users where id = any($1::uuid[])", [[gabe, keith]]);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.unstubAllGlobals();
  });

  it("creates, assigns, moves and deletes cards", async () => {
    const card = await createCard(actor, { title: "Fix login page", assignee: keithName, dueDate: "2026-12-20" });
    expect(card).toMatchObject({ title: "Fix login page", status: "todo", assignee: { id: keith }, dueDate: "2026-12-20", source: "web" });
    const moved = await updateCard(actor, `#${card.number}`, { status: "doing", description: "Use the new auth flow", dueDate: null });
    expect(moved).toMatchObject({ status: "doing", description: "Use the new auth flow", dueDate: null });
    expect((await listCards({ assignee: keith })).map((c) => c.id)).toContain(card.id);
    await expect(createCard(actor, { title: "x", dueDate: "2026-13-40" })).rejects.toThrow();
    await expect(createCard(actor, { title: "x", assignee: "nobody-here" })).rejects.toThrow(/No operator/);
    await deleteCard(actor, card.number);
    expect((await listCards()).map((c) => c.id)).not.toContain(card.id);
  });

  it("authenticates agents by token until it is revoked", async () => {
    const { id, token } = await createBoardToken(gabe, "Claude Code");
    expect(token).toMatch(/^pbt_/);
    expect(await boardActorForToken(token, "mcp")).toEqual({ userId: gabe, name: gabeName, email: `${gabe}@ops.invalid`, admin: false, via: "mcp" });
    expect(await boardActorForToken("pbt_not-a-real-token-at-all", "mcp")).toBeNull();
    const stored = await getPool().query("select token_hash from board_tokens where id=$1", [id]);
    expect(stored.rows[0].token_hash).not.toContain(token);
    await revokeBoardToken(gabe, id);
    expect(await boardActorForToken(token, "api")).toBeNull();
  });

  it("gives only admin keys the admin tools, acting as their operator", async () => {
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("APP_BASE_URL", "https://admin.example.test");
    const board = await createBoardToken(gabe, "Board only");
    const admin = await createBoardToken(gabe, "Claude admin", { admin: true });
    const boardActor = (await boardActorForToken(board.token, "mcp"))!;
    const adminActor = (await boardActorForToken(admin.token, "mcp"))!;
    expect(adminActor.admin).toBe(true);
    const names = async (a: BoardActor) =>
      ((await handleBoardMcp(a, { jsonrpc: "2.0", id: 1, method: "tools/list" }))?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(await names(boardActor)).not.toContain("admin_overview");
    expect(await names(adminActor)).toEqual(expect.arrayContaining(["admin_overview", "get_business", "read_conversation", "work_action", "admin_api", "list_cards"]));
    const call = (a: BoardActor, name: string, args: unknown, token?: string) =>
      handleBoardMcp(a, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, { token });
    expect(await call(boardActor, "admin_overview", {}, board.token)).toMatchObject({ error: { code: -32602 } });

    const overview = await call(adminActor, "admin_overview", {}, admin.token);
    expect(overview?.result).toMatchObject({ isError: false });
    expect(JSON.parse((overview?.result as { content: { text: string }[] }).content[0].text)).toHaveProperty("operations");
    const dismissed = await call(adminActor, "work_action", { action: "dismiss", kind: "staff", clientId: randomUUID(), id: randomUUID() }, admin.token);
    expect(dismissed?.result).toMatchObject({ isError: true, content: [{ text: "This job is no longer stopped." }] });

    const fetched: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
      fetched.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const api = await call(adminActor, "admin_api", { method: "GET", path: "/api/operator/channel-health" }, admin.token);
    expect(JSON.parse((api?.result as { content: { text: string }[] }).content[0].text)).toEqual({ status: 200, data: { ok: true } });
    expect(fetched).toEqual([{ url: "https://admin.example.test/api/operator/channel-health", auth: `Bearer ${admin.token}` }]);
    for (const path of ["/api/board/me", "/api/auth/logout", "https://evil.example/api/operator/x", "/api/operator/../auth/login"]) {
      const refused = await call(adminActor, "admin_api", { method: "POST", path }, admin.token);
      expect(refused?.result).toMatchObject({ isError: true });
    }
    expect(fetched).toHaveLength(1);
  });

  it("serves board tools over MCP", async () => {
    const mcpActor = { ...actor, via: "mcp" as const };
    const init = await handleBoardMcp(mcpActor, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(init?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "pronto-board" } });
    expect(await handleBoardMcp(mcpActor, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const list = await handleBoardMcp(mcpActor, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((list?.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["list_cards", "create_card", "update_card", "delete_card", "list_people"]),
    );
    const created = await handleBoardMcp(mcpActor, {
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "create_card", arguments: { title: "Write onboarding email", assignee: gabeName } },
    });
    const card = JSON.parse((created?.result as { content: { text: string }[] }).content[0].text);
    expect(card).toMatchObject({ title: "Write onboarding email", source: "mcp", assignee: { id: gabe } });
    const bad = await handleBoardMcp(mcpActor, {
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "update_card", arguments: { card: card.number, status: "later" } },
    });
    expect(bad?.result).toMatchObject({ isError: true });
  });

  it("runs Telegram slash commands as the linked operator", async () => {
    const gabeTg = 9_000_000 + Math.floor(Math.random() * 1_000_000);
    const keithTg = gabeTg + 1;
    const username = `gabe_${tag}`;
    const message = (text: string, fromId = gabeTg) => ({ message_id: 1, text, chat: { id: -100, type: "group" }, from: { id: fromId, username } });
    expect(await boardCommand(message("/mine", 1))).toMatch(/don't know you/);
    expect(await redeemTelegramLinkCode("notacode123", { id: gabeTg })).toBeNull();
    const code = await createTelegramLinkCode(gabe);
    expect(await redeemTelegramLinkCode(code, { id: gabeTg, username })).toMatchObject({ userId: gabe });
    expect(await redeemTelegramLinkCode(code, { id: gabeTg })).toBeNull(); // one use only
    await redeemTelegramLinkCode(await createTelegramLinkCode(keith), { id: keithTg, username: `keith_${tag}` });
    const added = await boardCommand(message(`/task@ProntoBoardBot Ship the board @keith_${tag} due 2026-12-24 | MCP and bot`));
    expect(added).toMatch(/^Added #\d+ Ship the board · Keith .* · due 2026-12-24$/);
    const number = Number(/#(\d+)/.exec(added!)![1]);
    expect(await boardCommand(message(`/move ${number} doing`))).toMatch(/^Moved to Doing/);
    expect(await boardCommand(message(`/assign #${number} @${username}`))).toMatch(new RegExp(`· ${gabeName}`));
    expect(await boardCommand(message("/mine"))).toMatch(new RegExp(`Doing: #${number} Ship the board`));
    expect(await boardCommand(message(`/card ${number}`))).toMatch(/MCP and bot/);
    expect(await boardCommand(message(`/done ${number}`))).toMatch(/^Done:/);
    expect(await boardCommand(message("/move 999999 doing"))).toMatch(/not found/);
    expect(await boardCommand(message("hello"))).toBeNull();
  });

  it("connects a bot from its token, sets the group from a link, and checks the webhook secret", async () => {
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const method = url.split("/").pop()!;
      calls.push({ method, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true, result: method === "getMe" ? { username: "ProntoBoardBot", is_bot: true } : {} }));
    }));
    vi.stubEnv("APP_BASE_URL", "https://board.example.test");
    const req = new Request("https://board.example.test/api/board/me", { method: "POST" });
    await expect(connectTelegramBot(req, gabe, "not-a-token")).rejects.toThrow(/BotFather/);
    await connectTelegramBot(req, gabe, "123456789:AAEfixtureTokenAbcdefghijklmnopqrstuv");
    const webhook = calls.find((c) => c.method === "setWebhook")!.body;
    expect(webhook.url).toBe("https://board.example.test/api/telegram/board");
    expect(calls.some((c) => c.method === "setMyCommands")).toBe(true);
    const stored = await getPool().query("select bot_token_ciphertext,webhook_secret_hash from board_telegram_config");
    expect(stored.rows[0].bot_token_ciphertext).not.toContain("AAEfixture");
    expect(stored.rows[0].webhook_secret_hash).not.toBe(webhook.secret_token);
    const hook = (secret?: string) => new Request("https://x/api/telegram/board", { method: "POST", headers: secret ? { "x-telegram-bot-api-secret-token": secret } : {} });
    expect(await telegramWebhookAuthorized(hook(String(webhook.secret_token)))).toBe(true);
    expect(await telegramWebhookAuthorized(hook("wrong"))).toBe(false);
    expect(await telegramWebhookAuthorized(hook())).toBe(false);

    calls.length = 0;
    const tgId = 8_000_000 + Math.floor(Math.random() * 1_000_000);
    const update = (id: number, text: string, chat: { id: number; type: string; title?: string }) =>
      handleTelegramUpdate({ update_id: id, message: { message_id: id, text, chat, from: { id: tgId, username: `gabe_${tag}` } } });
    await update(1, "/help", { id: -100, type: "group" });
    expect(calls).toHaveLength(0); // no board group yet
    const code = await createTelegramLinkCode(gabe);
    await update(2, `/start ${code}`, { id: -100, type: "supergroup", title: "Pronto team" });
    expect(String(calls[0].body.text)).toMatch(/This group is now the team board chat/);
    expect(await telegramStatus()).toMatchObject({ botUsername: "ProntoBoardBot", chatSet: true, chatTitle: "Pronto team" });
    await update(3, "/mine", { id: -999, type: "group" });
    expect(calls).toHaveLength(1); // other groups are ignored
    await update(4, "/mine", { id: -100, type: "supergroup" });
    await update(5, "/mine", { id: tgId, type: "private" });
    expect(calls.map((c) => c.body.chat_id)).toEqual([-100, -100, tgId]);
    await update(6, `/task Retried once @gabe_${tag}`, { id: -100, type: "supergroup" });
    await update(6, `/task Retried once @gabe_${tag}`, { id: -100, type: "supergroup" }); // Telegram redelivery
    expect(calls).toHaveLength(4);
    const made = await getPool().query("select count(*)::int as n from board_cards where title = 'Retried once'");
    expect(made.rows[0].n).toBe(1);
  });
});
