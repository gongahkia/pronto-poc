import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { createAgentKey, operatorForAgentKey, revokeAgentKey } from "@/lib/agent-keys";
import { handleOperatorMcp } from "@/lib/operator-mcp/server";
import type { SessionUser } from "@/lib/auth";

const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
dbDescribe("operator agent keys and the ops MCP server", () => {
  let gabe: string;
  let user: SessionUser;
  beforeEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    gabe = randomUUID();
    await getPool().query("insert into users(id,email,name,role,password_hash) values($1,$2,'Gabe Fixture','operator','!')", [gabe, `${gabe}@ops.invalid`]);
    user = { userId: gabe, name: "Gabe Fixture", email: `${gabe}@ops.invalid`, role: "operator", clientId: null };
  });
  afterEach(async () => {
    await getPool().query("delete from users where id=$1", [gabe]);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("signs an operator in by key until it is revoked, storing only a hash", async () => {
    const { id, token } = await createAgentKey(gabe, "Claude Code");
    expect(token).toMatch(/^pbt_/);
    expect(await operatorForAgentKey(token)).toEqual({ userId: gabe, name: "Gabe Fixture", email: `${gabe}@ops.invalid` });
    expect(await operatorForAgentKey("pbt_not-a-real-token-at-all")).toBeNull();
    const stored = await getPool().query("select token_hash from operator_agent_keys where id=$1", [id]);
    expect(stored.rows[0].token_hash).not.toContain(token);
    await revokeAgentKey(gabe, id);
    expect(await operatorForAgentKey(token)).toBeNull();
  });

  it("serves the ops tools as the key's operator and keeps admin_api to admin routes", async () => {
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    vi.stubEnv("APP_BASE_URL", "https://admin.example.test");
    const { token } = await createAgentKey(gabe, "Claude admin");
    const init = await handleOperatorMcp(user, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(init?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "pronto-ops" } });
    expect(await handleOperatorMcp(user, token, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const list = await handleOperatorMcp(user, token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = (list?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["admin_overview", "get_business", "read_conversation", "work_action", "admin_api"]));
    expect(names).not.toContain("list_cards");

    const call = (name: string, args: unknown) =>
      handleOperatorMcp(user, token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });
    const overview = await call("admin_overview", {});
    expect(overview?.result).toMatchObject({ isError: false });
    expect(JSON.parse((overview?.result as { content: { text: string }[] }).content[0].text)).toHaveProperty("operations");
    const dismissed = await call("work_action", { action: "dismiss", kind: "staff", clientId: randomUUID(), id: randomUUID() });
    expect(dismissed?.result).toMatchObject({ isError: true, content: [{ text: "This job is no longer stopped." }] });

    const fetched: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
      fetched.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const api = await call("admin_api", { method: "GET", path: "/api/operator/channel-health" });
    expect(JSON.parse((api?.result as { content: { text: string }[] }).content[0].text)).toEqual({ status: 200, data: { ok: true } });
    expect(fetched).toEqual([{ url: "https://admin.example.test/api/operator/channel-health", auth: `Bearer ${token}` }]);
    for (const path of ["/api/agent-keys", "/api/auth/logout", "https://evil.example/api/operator/x", "/api/operator/../auth/login"]) {
      expect((await call("admin_api", { method: "POST", path }))?.result).toMatchObject({ isError: true });
    }
    expect(fetched).toHaveLength(1);
    expect(await call("no_such_tool", {})).toMatchObject({ error: { code: -32602 } });
  });
});
