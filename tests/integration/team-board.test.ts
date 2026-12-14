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
  revokeBoardToken,
  setTelegramUsername,
  updateCard,
  type BoardActor,
} from "@/lib/board/store";
import { handleBoardMcp } from "@/lib/board/mcp";
import { boardCommand, handleTelegramUpdate, telegramWebhookAuthorized } from "@/lib/board/telegram";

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
    await getPool().query("delete from users where id = any($1::uuid[])", [[gabe, keith]]);
    vi.unstubAllEnvs();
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
    expect(await boardActorForToken(token, "mcp")).toEqual({ userId: gabe, name: gabeName, via: "mcp" });
    expect(await boardActorForToken("pbt_not-a-real-token-at-all", "mcp")).toBeNull();
    const stored = await getPool().query("select token_hash from board_tokens where id=$1", [id]);
    expect(stored.rows[0].token_hash).not.toContain(token);
    await revokeBoardToken(gabe, id);
    expect(await boardActorForToken(token, "api")).toBeNull();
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
    const username = `gabe_${tag}`;
    const message = (text: string, from = username) => ({ message_id: 1, text, chat: { id: -100, type: "group" }, from: { id: 9, username: from } });
    expect(await boardCommand(message("/mine", "stranger_x"))).toMatch(/don't know @stranger_x/);
    await setTelegramUsername(gabe, `@${username}`);
    await setTelegramUsername(keith, `keith_${tag}`);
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

  it("only accepts webhooks with the secret, and only answers the configured chat", async () => {
    vi.stubEnv("TELEGRAM_BOARD_WEBHOOK_SECRET", "board-secret-123456");
    vi.stubEnv("TELEGRAM_BOARD_BOT_TOKEN", "123:fixture");
    vi.stubEnv("TELEGRAM_BOARD_CHAT_ID", "-100");
    const request = (secret?: string) => new Request("https://x/api/telegram/board", { method: "POST", headers: secret ? { "x-telegram-bot-api-secret-token": secret } : {} });
    expect(telegramWebhookAuthorized(request("board-secret-123456"))).toBe(true);
    expect(telegramWebhookAuthorized(request("wrong-secret-1234567"))).toBe(false);
    expect(telegramWebhookAuthorized(request())).toBe(false);
    const sent = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: {} })));
    vi.stubGlobal("fetch", sent);
    await handleTelegramUpdate({ update_id: 1, message: { message_id: 1, text: "/help", chat: { id: -999, type: "group" }, from: { id: 1, username: "someone" } } });
    expect(sent).not.toHaveBeenCalled();
    await handleTelegramUpdate({ update_id: 2, message: { message_id: 2, text: "/help", chat: { id: -100, type: "group" }, from: { id: 1, username: "someone" } } });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String((sent.mock.calls[0] as unknown[])[1] && ((sent.mock.calls[0] as unknown[])[1] as RequestInit).body))).toMatchObject({ chat_id: -100 });
  });
});
