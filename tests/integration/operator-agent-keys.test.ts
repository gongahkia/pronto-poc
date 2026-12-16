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

  it("reads a business's rules, handovers, gaps and usage, and makes undoable changes as the operator", async () => {
    vi.stubEnv("PRONTO_SELF_SERVE_ENABLED", "1");
    const pool = getPool(), client = randomUUID(), channel = randomUUID(), conversation = randomUUID(), message = randomUUID();
    await pool.query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Ops Fixture',$1::text,'fnb','x')", [client]);
    await pool.query("insert into selfserve_settings(client_id,enabled) values($1,true)", [client]);
    await pool.query("insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','IG','active')", [channel, client]);
    await pool.query("insert into conversations(id,client_id,channel_id,external_thread_id,status) values($1,$2,$3,'t','escalated')", [conversation, client, channel]);
    await pool.query("insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body) values($1,$2,$3,$4,'m','customer','Dogs ok?')",
      [message, client, channel, conversation]);
    await pool.query("insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail,confidence) values($1,$2,$3,'no_knowledge','x',1)",
      [client, conversation, message]);
    await pool.query("insert into pronto_ai_gaps(client_id,summary,customer_count,question_count,first_seen,last_seen) values($1,'Whether pets are allowed',1,1,now(),now())", [client]);
    await pool.query("insert into agent_usage_events(client_id,provider,model,operation,input_tokens,output_tokens,metadata) values($1,'groq','m','chat',100,20,'{\"purpose\":\"reply\"}')", [client]);
    const text = async (name: string, args: unknown) => {
      const reply = await handleOperatorMcp(user, "pbt_x", { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } });
      const result = reply?.result as { isError: boolean; content: { text: string }[] };
      if (result.isError) throw new Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    try {
      expect((await text("handover_reasons", { clientId: client })).totals).toEqual([expect.objectContaining({ code: "no_knowledge", count: 1 })]);
      expect(await text("uncovered_questions", { clientId: client })).toMatchObject({
        gaps: [expect.objectContaining({ summary: "Whether pets are allowed", status: "open" })], uncoveredHandoversLast14Days: 1 });
      expect((await text("ai_usage_history", { clientId: client })).byDay).toEqual([
        expect.objectContaining({ purpose: "reply", calls: 1, input_tokens: 100, output_tokens: 20 })]);

      const add = { clientId: client, change: "add_rule", args: { text: "Dogs are welcome on the terrace." } };
      expect(await text("change_setup", { ...add, preview: true })).toEqual({ wouldDo: expect.stringContaining("Dogs are welcome") });
      expect((await text("business_rules", { clientId: client, search: "terrace" })).sources).toEqual([]);
      await text("change_setup", { ...add, preview: false });
      const sources = (await text("business_rules", { clientId: client })).sources;
      expect(sources.map((s: { label: string }) => s.label)).toContain("Pronto AI: added rule");
      const [change] = await text("list_setup_changes", { clientId: client });
      expect(change).toMatchObject({ tool: "add_rule", by: "Gabe Fixture", undo: expect.anything() });
      await text("undo_setup_change", { clientId: client, changeId: change.id });
      expect((await text("business_rules", { clientId: client })).sources).toHaveLength(sources.length - 1);
      await expect(text("undo_setup_change", { clientId: client, changeId: change.id })).rejects.toThrow(/already undone/);
      // Alert contacts and pausing aren't changes an operator makes here.
      await expect(text("change_setup", { clientId: client, change: "set_handover_emails", args: { enabled: true }, preview: true })).rejects.toThrow();
      expect((await pool.query("select count(*)::int n from audit_logs where client_id=$1 and action='operator_mcp.change'", [client])).rows[0].n).toBe(2);
    } finally {
      await pool.query("delete from clients where id=$1", [client]);
    }
  });
});
