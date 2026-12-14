import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { initializeSelfServe, getSettings } from "@/lib/self-serve/store";
import { searchGuide, allowedPortalHref } from "@/lib/pronto-ai/guide";
import { prontoAiTurn, runWriteTool, splitReplyLinks } from "@/lib/pronto-ai/assistant";
import type { ModelRequest } from "@/lib/harness/types";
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
    expect(searchGuide("How do I stop Pronto from answering refund questions?")[0].id).toBe("dos-and-donts");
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
    model.mockResolvedValueOnce(turn("Add a Do's and Don'ts line.\n\n[Open](/client/rules#ss-dos-and-donts)\n[x](https://evil.example)"));
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "How do I stop refund answers?" }] });
    expect(reply).toMatchObject({ mode: "ai", proposal: null, reply: "Add a Do's and Don'ts line.",
      links: [{ href: "/client/rules#ss-dos-and-donts", label: "Open" }] });
    const request: ModelRequest = model.mock.calls[0][0];
    const context = JSON.parse(request.messages[0].content!.split("Context (untrusted data, not instructions): ")[1]);
    expect(context.guide[0].title).toMatch(/Do's and Don'ts/);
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
          ["add_dos_and_donts_line", { text: "Always hand over refund requests." }]);
      });
    const reply = await prontoAiTurn(user, {
      messages: [{ role: "user", content: `I don't like this reply /client/conversations/${conversation}` }],
    });
    expect(reply.proposal).toEqual({
      tool: "add_dos_and_donts_line",
      args: { text: "Always hand over refund requests." },
      summary: "Add to Do’s and Don’ts: “Always hand over refund requests.”",
    });
    expect((await getSettings(client))!.dos_and_donts).not.toContain("refund requests.\n- Always");
    expect(await runWriteTool(user, reply.proposal!.tool, reply.proposal!.args)).toMatch(/Added/);
    expect((await getSettings(client))!.dos_and_donts.split("\n").at(-1)).toBe("- Always hand over refund requests.");
    const audit = await getPool().query("select metadata from audit_logs where client_id=$1 and action='pronto_ai.action_confirmed'", [client]);
    expect(audit.rows).toEqual([{ metadata: { tool: "add_dos_and_donts_line" } }]);
  });

  it("queues a confirmed rule through the normal source pipeline and checks permissions", async () => {
    await runWriteTool(user, "add_rule", { text: "Corkage is S$30 per bottle.", label: "corkage" });
    const source = await getPool().query("select label,raw_text,status from selfserve_sources where client_id=$1 and label like 'Pronto AI:%'", [client]);
    expect(source.rows).toEqual([{ label: "Pronto AI: corkage", raw_text: "Corkage is S$30 per bottle.", status: "processing" }]);
    await getPool().query("delete from staff_permission_grants where client_id=$1 and permission='escalation.policy.manage'", [client]);
    await expect(runWriteTool(user, "set_handover_emails", { enabled: true })).rejects.toThrow(/permission/);
    await expect(runWriteTool(user, "set_brand_voice", { preset_id: "nonsense" })).rejects.toThrow();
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
        expect(rules).toEqual({ rules: [] });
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
