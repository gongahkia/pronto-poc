// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";

// The team board app (board/) against a real Postgres. It uses its own schema
// in the disposable test database, so it never touches Pronto's tables.
const SCHEMA = "board_app_test";
const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;

dbDescribe("team board app", () => {
  let store: typeof import("../../board/lib/store");
  let telegram: typeof import("../../board/lib/telegram");
  let access: typeof import("../../board/lib/access");
  let mcp: typeof import("../../board/lib/mcp");
  let db: typeof import("../../board/lib/db");
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  let members = new Set<number>();

  beforeAll(async () => {
    const base = process.env.DATABASE_URL!;
    const admin = new Client({ connectionString: base });
    await admin.connect();
    await admin.query(`drop schema if exists ${SCHEMA} cascade; create schema ${SCHEMA}`);
    await admin.end();
    const url = new URL(base);
    url.searchParams.set("options", `-c search_path=${SCHEMA}`);
    vi.stubEnv("DATABASE_URL", url.toString());
    vi.stubEnv("BOARD_SESSION_SECRET", "fixture-session-secret-with-more-than-32-chars");
    vi.stubEnv("BOARD_TELEGRAM_BOT_TOKEN", "123456:fixture-bot-token-not-real-aaaaaaaaaaaa");
    vi.stubEnv("BOARD_SETUP_CODE", "fixture-setup-code");
    vi.stubEnv("BOARD_PUBLIC_URL", "https://board.example.test");
    db = await import("../../board/lib/db");
    store = await import("../../board/lib/store");
    telegram = await import("../../board/lib/telegram");
    access = await import("../../board/lib/access");
    mcp = await import("../../board/lib/mcp");
  });
  afterAll(async () => {
    await db.closeDb();
    const admin = new Client({ connectionString: process.env.DATABASE_URL!.replace(/[?&]options=[^&]*/, "") });
    vi.unstubAllEnvs();
    await admin.connect();
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.end();
  });
  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const method = String(url).split("/").pop()!;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({ method, body });
      if (method === "getChatMember")
        return Response.json({ ok: true, result: { status: members.has(Number(body.user_id)) ? "member" : "left" } });
      return Response.json({ ok: true, result: true });
    }));
  });

  const update = (id: number, text: string, from: { id: number; username?: string; first_name?: string }, chat = { id: -100777, type: "supergroup", title: "Team" }) =>
    telegram.handleTelegramUpdate({ update_id: id, message: { message_id: id, text, chat, from } });
  const lastReply = () => String(sent.filter((s) => s.method === "sendMessage").at(-1)?.body.text ?? "");

  it("is set up from the team group, then serves its members by Telegram, MCP and keys", async () => {
    const gabe = { id: 9001, username: "gabe_fixture", first_name: "Gabe" };
    const keith = { id: 9002, username: "keith_fixture", first_name: "Keith" };
    const outsider = { id: 9003, username: "outsider_fixture", first_name: "Outsider" };
    members = new Set([gabe.id, keith.id]);

    await update(1, "/setup wrong-code", gabe);
    expect(lastReply()).toMatch(/isn't right/);
    await update(2, "/setup fixture-setup-code", gabe);
    expect(lastReply()).toMatch(/now the team board's group/);
    expect((await access.boardSettings()).chatId).toBe("-100777");

    await update(3, "/mine", keith); // writing in the group makes Keith a person
    await update(4, "/task Ship the board @keith_fixture due 2026-12-24 | MCP and bot", gabe);
    expect(lastReply()).toMatch(/^Added #\d+ Ship the board · Keith · due 2026-12-24/);
    await update(4, "/task Ship the board again", gabe); // redelivered update id: ignored
    expect((await store.listCards()).filter((c) => c.title.startsWith("Ship the board"))).toHaveLength(1);

    const [card] = await store.listCards();
    await update(5, `/move ${card.number} doing`, keith, { id: keith.id, type: "private", title: "" });
    expect(lastReply()).toMatch(/^Moved to Doing/);

    await update(6, "/board", outsider, { id: outsider.id, type: "private", title: "" });
    expect(lastReply()).toMatch(/members of the team's Telegram group/);
    await update(7, "/board", outsider, { id: -555, type: "group", title: "Another group" });
    expect(sent.filter((s) => s.method === "sendMessage")).toHaveLength(6); // quiet in other groups

    const keithPerson = (await store.listPeople()).find((p) => p.telegramUsername === "keith_fixture")!;
    const { token, id } = await store.createBoardToken(keithPerson.id, "Claude Code");
    expect(token).toMatch(/^pbk_/);
    expect(await store.personForToken(token)).toBe(keithPerson.id);
    const actor = { personId: keithPerson.id, name: keithPerson.name, via: "mcp" as const };
    const created = await mcp.handleBoardMcp(actor, {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_card", arguments: { title: "Write the README", assignee: "gabe" } },
    });
    expect(JSON.parse((created?.result as { content: { text: string }[] }).content[0].text)).toMatchObject({ title: "Write the README", source: "mcp", assignee: { name: "Gabe" } });

    // Leaving the group ends access at the next membership check.
    members = new Set([gabe.id]);
    expect(await access.activePerson(keithPerson.id, Date.now() + 2 * 60 * 60 * 1000)).toBeNull();
    await store.revokeBoardToken(keithPerson.id, id);
    expect(await store.personForToken(token)).toBeNull();
  });
});
