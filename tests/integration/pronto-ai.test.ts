import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { initializeSelfServe, getSettings } from "@/lib/self-serve/store";
import { searchGuide, allowedPortalHref } from "@/lib/pronto-ai/guide";
import { prontoAiTurn } from "@/lib/pronto-ai/assistant";
import { runWriteTool } from "@/lib/pronto-ai/tools";
import { PilotModelAllowanceError } from "@/lib/private-pilot";
import { ProviderRequestError } from "@/lib/llm/errors";

const model = vi.hoisted(() => vi.fn());
vi.mock("@/lib/self-serve/model", async (original) => ({
  ...(await original<typeof import("@/lib/self-serve/model")>()),
  selfServeModel: model,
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
});

const turn = (value: Record<string, unknown>) => ({
  model: "canned-test",
  value: { reply: "", links: [], tool: "none", tool_text: "", tool_id: "", tool_preset: "", tool_enabled: false, ...value },
});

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
    model.mockResolvedValueOnce(turn({
      reply: "Add a Do's and Don'ts line.",
      links: [{ href: "/client/rules#ss-dos-and-donts", label: "Open" }, { href: "https://evil.example", label: "x" }],
    }));
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "How do I stop refund answers?" }] });
    expect(reply).toMatchObject({ mode: "ai", proposal: null, links: [{ href: "/client/rules#ss-dos-and-donts", label: "Open" }] });
    const data = model.mock.calls[0][3];
    expect(data.guide[0].title).toMatch(/Do's and Don'ts/);
    expect(model.mock.calls[0][1]).toBe("assistant");
  });

  it("reads a pasted conversation, then proposes a fix the owner confirms", async () => {
    model
      .mockResolvedValueOnce(turn({ tool: "get_conversation", tool_id: `https://app/client/conversations/${conversation}` }))
      .mockImplementationOnce(async (_c, _p, _i, data) => {
        expect(data.toolResults[0].result.messages.map((m: { text: string }) => m.text)).toContain("Sure, refunds take 3 days.");
        return turn({
          reply: "Pronto answered a refund question. I suggest handing those to you.",
          tool: "add_dos_and_donts_line",
          tool_text: "Always hand over refund requests.",
        });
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
      .mockResolvedValueOnce(turn({ tool: "list_waiting" }))
      .mockImplementationOnce(async (_c, _p, _i, data) => {
        expect(data.toolResults[0].result).toMatchObject({
          waiting: 1,
          conversations: [{ link: `/client/conversations/${conversation}`, latestCustomerMessage: "Can I get a refund?" }],
        });
        return turn({ reply: "**1** customer is waiting.", links: [{ href: `/client/conversations/${conversation}`, label: "Open it" }] });
      });
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "any customers to check?" }] });
    expect(reply).toMatchObject({ mode: "ai", reply: "**1** customer is waiting.", links: [{ href: `/client/conversations/${conversation}` }] });
    expect(model).toHaveBeenCalledTimes(3);
  });

  it("falls back to the guide when the AI allowance is used up", async () => {
    model.mockRejectedValueOnce(new PilotModelAllowanceError(new Date()));
    const reply = await prontoAiTurn(user, { messages: [{ role: "user", content: "How do I change my brand voice tone?" }] });
    expect(reply.mode).toBe("guide");
    expect(reply.reply).toMatch(/allowance/);
    expect(reply.links[0].href).toBe("/client/voice");
  });
});
