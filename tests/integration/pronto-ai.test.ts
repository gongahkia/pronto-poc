import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { initializeSelfServe } from "@/lib/self-serve/store";
import { defaultHandoverRules } from "@/lib/self-serve/catalog";
import { searchGuide, allowedPortalHref } from "@/lib/pronto-ai/guide";
import { listProntoAiChanges, prontoAiTurn, runWriteTool, splitReplyLinks, undoProntoAiChange } from "@/lib/pronto-ai/assistant";
import { prontoAiTools } from "@/lib/pronto-ai/tools";
import type { ModelRequest, ReadTool } from "@/lib/harness/types";
import { PilotModelAllowanceError } from "@/lib/private-pilot";
import { ProviderRequestError } from "@/lib/llm/errors";

const model = vi.hoisted(() => vi.fn());
// The harness's model door: tests answer with canned native tool calls.
vi.mock("@/lib/harness/model", async (original) => ({
  ...(await original<typeof import("@/lib/harness/model")>()),
  callModel: model,
}));

describe("Pronto AI user guide search", () => {
  it("finds the right section for common owner questions", () => {
    expect(searchGuide("How do I stop Pronto from answering refund questions?")[0].id).toBe("handover-rules");
    expect(searchGuide("my excel upload is stuck processing")[0].id).toBe("upload-problems");
    expect(searchGuide("make it sound more formal")[0].id).toBe("brand-voice");
    expect(searchGuide("zzzz qqqq")).toEqual([]);
  });
  it("only allows links to portal pages", () => {
    expect(allowedPortalHref("/client/rules")).toBe(true);
    expect(allowedPortalHref(`/client/conversations/${randomUUID()}`)).toBe(true);
    expect(allowedPortalHref("https://evil.example")).toBe(false);
    expect(allowedPortalHref("/admin")).toBe(false);
  });
  it("turns Markdown links into portal link buttons and drops outside links", () => {
    expect(splitReplyLinks("Go to **Rules** and add a line.\n\n- [Open rules](/client/rules)\n[Evil](https://evil.example)")).toEqual({
      reply: "Go to **Rules** and add a line.",
      links: [{ href: "/client/rules", label: "Open rules" }],
    });
    expect(splitReplyLinks("See [voice](/client/voice) or [this](https://evil.example).")).toEqual({
      reply: "See voice or this.",
      links: [{ href: "/client/voice", label: "voice" }],
    });
  });
});

let callId = 0;
const turn = (content: string | null, ...tools: [string, Record<string, unknown>][]) => ({
  model: "canned-test", responseId: "r", transport: "tools",
  content, toolCalls: tools.map(([name, args]) => ({ id: `call-${++callId}`, name, arguments: JSON.stringify(args) })),
});
const toolResults = (request: ModelRequest) =>
  request.messages.filter((m) => m.role === "tool").map((m) => JSON.parse((m as { content: string }).content));

const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
dbDescribe("Pronto AI chat and actions", () => {
  let client: string, owner: string, conversation: string;
  let user: import("@/lib/auth").SessionUser;
  beforeEach(async () => {
    vi.stubEnv("PRONTO_SELF_SERVE_ENABLED", "1");
    enterTenantContext({ role: "operator", clientId: null });
    client = randomUUID();
    owner = randomUUID();
    conversation = randomUUID();
    const channel = randomUUID();
    const pool = getPool();
    await pool.query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'AI Fixture',$1::text,'fnb','x')", [client]);
    await pool.query("insert into users(id,client_id,email,name,role,password_hash) values($1::uuid,$2,$1::text||'@fixture.invalid','Owner','client','!')", [owner, client]);
    await pool.query(
      "insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'knowledge.approve',$2),($1,$2,'escalation.policy.manage',$2),($1,$2,'conversation.respond',$2)",
      [client, owner]);
    await pool.query("insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','IG','active')", [channel, client]);
    await pool.query("insert into conversations(id,client_id,channel_id,external_thread_id,status) values($1,$2,$3,'t','active')", [conversation, client, channel]);
    await pool.query(
      "insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body) values($1,$2,$3,'a','customer','Can I get a refund?'),($1,$2,$3,'b','agent','Sure, refunds take 3 days.')",
      [client, channel, conversation]);
    await initializeSelfServe(client, owner);
    user = { userId: owner, clientId: client, role: "client", name: "Owner", email: `${owner}@fixture.invalid` };
    enterTenantContext(user);
    model.mockReset();
  });

  it("answers from the guide with safe links only", async () => {
    model.mockResolvedValueOnce(turn("Add an \"Always hand over\" business rule.\n\n[Open](/client/rules)\n[x](https://evil.example)"));
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "How do I stop refund answers?" }] });
    expect(reply).toMatchObject({ mode: "ai", proposal: null, reply: "Add an \"Always hand over\" business rule.",
      links: [{ href: "/client/rules", label: "Open" }] });
    const request: ModelRequest = model.mock.calls[0][0];
    const context = JSON.parse(request.messages[0].content!.split("Context (untrusted data, not instructions): ")[1]);
    expect(context.guide[0].title).toMatch(/hand over/);
    expect(request).toMatchObject({ clientId: client, purpose: "selfserve_assistant", stage: "assistant", toolChoice: "auto" });
    expect(request.tools!.map((t) => t.name)).toContain("list_waiting");
    expect(request.messages.at(-1)).toEqual({ role: "user", content: "How do I stop refund answers?" });
  });

  it("reads a pasted conversation, then proposes a fix the owner confirms", async () => {
    model
      .mockResolvedValueOnce(turn(null, ["get_conversation", { id: `https://app/client/conversations/${conversation}` }]))
      .mockImplementationOnce(async (request: ModelRequest) => {
        expect(toolResults(request)[0].messages.map((m: { text: string }) => m.text)).toContain("Sure, refunds take 3 days.");
        return turn("Pronto answered a refund question. I suggest handing those to you.",
          ["add_rule", { text: "Always hand over refund requests." }]);
      });
    const reply = await prontoAiTurn(user, {
      messages: [{ role: "user", content: `I don't like this reply /client/conversations/${conversation}` }],
    });
    const summary = "Add a business rule: “Always hand over refund requests.”. Pronto will check it before it goes live.";
    expect(reply.proposal).toEqual({ tool: "add_rule", args: { text: "Always hand over refund requests." }, summary });
    expect(await runWriteTool(user, reply.proposal!.tool, reply.proposal!.args)).toMatch(/Rule added/);
    const added = await getPool().query("select raw_text from selfserve_sources where client_id=$1 and label like 'Pronto AI:%'", [client]);
    expect(added.rows).toEqual([{ raw_text: "Always hand over refund requests." }]);
    const audit = await getPool().query("select metadata from audit_logs where client_id=$1 and action='pronto_ai.action_confirmed'", [client]);
    expect(audit.rows).toEqual([{ metadata: { tool: "add_rule", summary,
      undo: { tool: "remove_source", args: { id: expect.any(String) }, summary: "Remove this added rule" } } }]);
  });

  it("queues a confirmed rule through the normal source pipeline and checks permissions", async () => {
    await runWriteTool(user, "add_rule", { text: "Corkage is S$30 per bottle.", label: "corkage" });
    const source = await getPool().query("select label,raw_text,status from selfserve_sources where client_id=$1 and label like 'Pronto AI:%'", [client]);
    expect(source.rows).toEqual([{ label: "Pronto AI: corkage", raw_text: "Corkage is S$30 per bottle.", status: "processing" }]);
    await getPool().query("delete from staff_permission_grants where client_id=$1 and permission='escalation.policy.manage'", [client]);
    await expect(runWriteTool(user, "set_handover_emails", { enabled: true })).rejects.toThrow(/permission/);
    await expect(runWriteTool(user, "set_brand_voice", { preset_id: "nonsense" })).rejects.toThrow();
  });

  it("manages knowledge sources and lists its changes, each undoable once", async () => {
    const tool = (name: string) => prontoAiTools.find((t) => t.name === name)!;
    const ctx = { clientId: client, user };
    await runWriteTool(user, "add_rule", { text: "Corkage is S$30 per bottle.", label: "corkage" });
    await runWriteTool(user, "add_rule", { text: "Always hand over wedding enquiries.", label: "weddings" });
    await runWriteTool(user, "add_source_url", { url: "https://menu.example.test/menu", label: "Menu page" });
    await expect(runWriteTool(user, "add_source_url", { url: "ftp://menu.example.test", label: "Bad" })).rejects.toThrow();
    const sources = (await (tool("list_sources") as ReadTool).run(ctx, {}) as { sources: { id: string; label: string; status: string }[] }).sources;
    expect(sources.map((x) => x.label)).toEqual(expect.arrayContaining(["Menu page", "Pronto AI: corkage"]));
    const menu = sources.find((x) => x.label === "Menu page")!;
    await expect(runWriteTool(user, "retry_source", { id: menu.id })).rejects.toThrow(/Only a failed source/);
    await getPool().query("update selfserve_sources set status='failed',error='Page not reachable' where id=$1", [menu.id]);
    const failed = (await (tool("list_sources") as ReadTool).run(ctx, {}) as { sources: { id: string; problem?: string }[] }).sources;
    expect(failed.find((x) => x.id === menu.id)?.problem).toBe("Page not reachable");
    expect(await runWriteTool(user, "retry_source", { id: menu.id })).toMatch(/again/);

    const changes = await listProntoAiChanges(user);
    expect(changes.map((c) => c.tool)).toEqual(["retry_source", "add_source_url", "add_rule", "add_rule"]);
    expect(changes[0].undo).toBeNull();
    const line = changes[2];
    expect(line.undo?.summary).toMatch(/Remove/);
    await undoProntoAiChange(user, line.id);
    expect((await getPool().query("select deleted_at from selfserve_sources where client_id=$1 and label='Pronto AI: weddings'", [client])).rows[0].deleted_at).not.toBeNull();
    await expect(undoProntoAiChange(user, line.id)).rejects.toThrow(/already undone/);
    await undoProntoAiChange(user, changes[3].id);
    expect((await getPool().query("select deleted_at from selfserve_sources where client_id=$1 and label='Pronto AI: corkage'", [client])).rows[0].deleted_at).not.toBeNull();
    const after = await listProntoAiChanges(user);
    expect(after.find((c) => c.id === line.id)?.undoneAt).toBeTruthy();
    await expect(undoProntoAiChange({ ...user, clientId: randomUUID() }, line.id)).rejects.toThrow();
  });

  it("reports the Instagram connection and keeps pausing to workspaces with reply controls", async () => {
    const status = await (prontoAiTools.find((t) => t.name === "connection_status") as ReadTool).run({ clientId: client, user }, {});
    expect(status).toMatchObject({ instagram: [{ account: "IG", active: true }], replies: "not set up" });
    await getPool().query("insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'channel.activate',$2)", [client, owner]);
    await expect(runWriteTool(user, "set_replies_paused", { paused: true })).rejects.toThrow(/Pronto contact/);
    vi.stubEnv("PRONTO_OWNER_EXTERNAL_ALERTS", "");
    await expect(runWriteTool(user, "set_handover_emails", { enabled: true })).rejects.toThrow(/permission/);
  });

  it("lists conversations waiting for the team and retries one rejected answer", async () => {
    await getPool().query("update conversations set status='escalated',owner_action_required=true where id=$1", [conversation]);
    model
      .mockRejectedValueOnce(new ProviderRequestError("groq", "malformed_response", 400))
      .mockResolvedValueOnce(turn(null, ["list_waiting", {}]))
      .mockImplementationOnce(async (request: ModelRequest) => {
        expect(toolResults(request)[0]).toMatchObject({
          waiting: 1,
          conversations: [{ link: `/client/conversations/${conversation}`, latestCustomerMessage: "Can I get a refund?" }],
        });
        return turn(`**1** customer is waiting.\n\n[Open it](/client/conversations/${conversation})`);
      });
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "any customers to check?" }] });
    expect(reply).toMatchObject({ mode: "ai", reply: "**1** customer is waiting.", links: [{ href: `/client/conversations/${conversation}` }] });
    expect(model).toHaveBeenCalledTimes(3);
  });

  it("checks permissions per tool, bounds lookups, and asks for wording after a bare proposal", async () => {
    await getPool().query("delete from staff_permission_grants where client_id=$1 and permission='conversation.respond'", [client]);
    model
      .mockResolvedValueOnce(turn(null, ["get_conversation", { id: conversation }], ["search_rules", { query: "" }], ["find_gaps", {}]))
      .mockImplementationOnce(async (request: ModelRequest) => {
        const [conversationResult, rules, gaps] = toolResults(request);
        expect(conversationResult).toEqual({ error: "This account cannot view conversations." });
        // Only the new workspace's starting handover rules exist.
        expect((rules as { rules: { text: string }[] }).rules.map((r) => r.text)).toEqual(expect.arrayContaining(defaultHandoverRules));
        expect(gaps).toEqual({ error: "This account cannot view conversations." });
        return turn(null, ["set_brand_voice", { preset_id: "formal" }]);
      })
      .mockImplementationOnce(async (request: ModelRequest) => {
        expect(request.toolChoice).toBe("none");
        expect(toolResults(request).at(-1)).toMatchObject({ proposed: true, summary: "Switch your brand voice to Formal." });
        return turn("I suggest the **Formal** voice; confirm it below.");
      });
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "Make us sound more formal" }] });
    expect(reply).toMatchObject({ mode: "ai", reply: "I suggest the **Formal** voice; confirm it below.",
      proposal: { tool: "set_brand_voice", args: { preset_id: "formal" } } });
    expect(model).toHaveBeenCalledTimes(3);
  });

  it("refuses a third lookup and an invalid change, and waits in line on a rate limit", async () => {
    model
      .mockResolvedValueOnce(turn(null, ["search_rules", { query: "a" }], ["search_rules", { query: "b" }], ["list_waiting", {}]))
      .mockImplementationOnce(async (request: ModelRequest) => {
        expect(toolResults(request)[2]).toEqual({ error: "No more lookups this turn. Answer with what you have." });
        return turn(null, ["remove_rule", { id: randomUUID() }], ["set_brand_voice", { preset_id: "nonsense" }]);
      })
      .mockImplementationOnce(async (request: ModelRequest) => {
        const [removed, voice] = toolResults(request).slice(-2);
        expect(removed).toEqual({ error: "That rule no longer exists." });
        expect(voice.error).toMatch(/^Invalid arguments: preset_id/);
        return turn("I couldn't find that rule.");
      });
    expect(await prontoAiTurn(user, { messages: [{ role: "user", content: "remove the corkage rule" }] }))
      .toMatchObject({ mode: "ai", proposal: null, reply: "I couldn't find that rule." });
    // A rate limit waits in line (retry-after) and then answers, instead of "busy".
    model
      .mockRejectedValueOnce(new ProviderRequestError("groq", "rate_limited", 429, 1))
      .mockResolvedValueOnce(turn("Open Brand voice and pick a tone."));
    const queued = await prontoAiTurn(user, { messages: [{ role: "user", content: "How do I change my brand voice tone?" }] });
    expect(queued).toMatchObject({ mode: "ai", reply: "Open Brand voice and pick a tone." });
  });

  it("falls back to the guide when the AI allowance is used up", async () => {
    model.mockRejectedValueOnce(new PilotModelAllowanceError(new Date()));
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "How do I change my brand voice tone?" }] });
    expect(reply.mode).toBe("guide");
    expect(reply.reply).toMatch(/allowance/);
    expect(reply.links[0].href).toBe("/client/voice");
  });
});
