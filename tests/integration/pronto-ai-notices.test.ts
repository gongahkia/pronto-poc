import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import type { SessionUser } from "@/lib/auth";

// Pronto AI raising handovers and gaps in the owner's chat by itself.
const model = vi.hoisted(() => vi.fn());
vi.mock("@/lib/harness/structured", async (original) => ({
  ...(await original<typeof import("@/lib/harness/structured")>()),
  runStructured: model,
}));
import { listNotices, markNoticesRead, refreshDueGaps, refreshGaps } from "@/lib/pronto-ai/notices";
import { prontoAiTools } from "@/lib/pronto-ai/tools";
import { runWriteTool } from "@/lib/pronto-ai/assistant";
import type { ReadTool } from "@/lib/harness/types";

const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
dbDescribe("Pronto AI notices", () => {
  let client: string, owner: string, channel: string, user: SessionUser;
  const pool = () => getPool();
  // One customer conversation with one question, handed over for `reason`.
  async function handover(body: string, reason: string, at = new Date(), waiting = true) {
    const conversation = randomUUID(), message = randomUUID();
    await pool().query(
      "insert into conversations(id,client_id,channel_id,external_thread_id,status,owner_action_required) values($1,$2,$3,$6,$4,$5)",
      [conversation, client, channel, waiting ? "escalated" : "active", waiting, conversation]);
    await pool().query(
      "insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body,created_at) values($1,$2,$3,$4,$7,'customer',$5,$6)",
      [message, client, channel, conversation, body, at, message]);
    await pool().query(
      "insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail,confidence,created_at) values($1,$2,$3,$4,'fixture',1,$5)",
      [client, conversation, message, reason, at]);
    return conversation;
  }
  beforeEach(async () => {
    vi.stubEnv("PRONTO_SELF_SERVE_ENABLED", "1");
    enterTenantContext({ role: "operator", clientId: null });
    client = randomUUID(); owner = randomUUID(); channel = randomUUID();
    await pool().query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Notice Fixture',$1::text,'fnb','x')", [client]);
    await pool().query("insert into users(id,client_id,email,name,role,password_hash) values($1::uuid,$2,$1::text||'@fixture.invalid','Owner','client','!')", [owner, client]);
    await pool().query(
      "insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'knowledge.approve',$2),($1,$2,'conversation.respond',$2)",
      [client, owner]);
    await pool().query("insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','IG','active')", [channel, client]);
    await pool().query("insert into selfserve_settings(client_id,enabled) values($1,true)", [client]);
    user = { userId: owner, clientId: client, role: "client", name: "Owner", email: `${owner}@fixture.invalid` };
    model.mockReset();
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await pool().query("delete from clients where id=$1", [client]);
    await pool().query("delete from users where id=$1", [owner]);
    vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });

  it("posts each waiting handover once, then nothing after it is read", async () => {
    const waiting = await handover("Can I bring my dog?", "no_knowledge");
    await handover("Already answered by the owner", "no_knowledge", new Date(), false);
    enterTenantContext(user);
    const first = await listNotices(user);
    expect(first.notices).toHaveLength(1);
    expect(first.notices[0]).toMatchObject({ kind: "handover", link: { href: `/client/conversations/${waiting}` } });
    expect(first.notices[0].text).toContain("Can I bring my dog?");
    await markNoticesRead(user, first.until);
    expect((await listNotices(user)).notices).toEqual([]);
    // Reading can't be pushed into the future.
    await markNoticesRead(user, new Date(Date.now() + 86_400_000).toISOString());
    enterTenantContext({ role: "operator", clientId: null });
    await new Promise((resolve) => setTimeout(resolve, 20)); // a later millisecond than the read
    await handover("Do you have parking?", "no_knowledge");
    enterTenantContext(user);
    expect((await listNotices(user)).notices.map((n) => n.text)).toEqual([expect.stringContaining("parking")]);
  });

  it("shows nothing to staff who can't view conversations", async () => {
    await handover("Can I bring my dog?", "no_knowledge");
    await pool().query("delete from staff_permission_grants where client_id=$1 and permission='conversation.respond'", [client]);
    enterTenantContext(user);
    expect((await listNotices(user)).notices).toEqual([]);
  });

  it("groups uncovered questions into gaps and raises one that several customers hit", async () => {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await handover("Can I bring my dog?", "no_knowledge", ago(4));
    await handover("are pets allowed inside", "no_relevant_knowledge", ago(3));
    await handover("Do you have a high chair?", "no_knowledge", ago(2));
    await handover("I want a refund", "selfserve_handover", ago(1));
    model.mockImplementationOnce(async (_client, stage, _instructions, data) => {
      expect(stage).toBe("gap_finder");
      expect(data.questions.map((q: { text: string }) => q.text)).toEqual(["Can I bring my dog?", "are pets allowed inside", "Do you have a high chair?"]);
      return { model: "canned-test", value: { gaps: [
        { existing: "none", summary: "Whether pets are allowed", questions: ["1", "2", "9"] },
        { existing: "none", summary: "High chairs for children", questions: ["3", "1"] },
      ] } };
    });
    expect(await refreshGaps(client)).toBe("updated");
    const gaps = (await pool().query("select summary,customer_count,question_count,notified_at from pronto_ai_gaps where client_id=$1 order by summary", [client])).rows;
    expect(gaps).toEqual([
      expect.objectContaining({ summary: "High chairs for children", customer_count: 1, question_count: 1, notified_at: null }),
      expect.objectContaining({ summary: "Whether pets are allowed", customer_count: 2, question_count: 2, notified_at: expect.any(Date) }),
    ]);
    // Nothing new since: no model call.
    expect(await refreshGaps(client)).toBe("skipped");
    expect(model).toHaveBeenCalledTimes(1);
    enterTenantContext(user);
    const gapNotice = (await listNotices(user)).notices.find((n) => n.kind === "gap")!;
    expect(gapNotice.text).toContain("2 customers have asked about something your rules don’t cover: Whether pets are allowed");
  });

  it("raises a gap one customer hit once it has been open for three days, without a model call", async () => {
    const old = new Date(Date.now() - 4 * 86_400_000);
    await handover("Do you sell gift cards?", "no_knowledge", old);
    model.mockResolvedValueOnce({ model: "canned-test", value: { gaps: [{ existing: "none", summary: "Gift cards", questions: ["1"] }] } });
    await refreshGaps(client, old);
    expect((await pool().query("select notified_at from pronto_ai_gaps where client_id=$1", [client])).rows[0].notified_at).toBeNull();
    expect(await refreshDueGaps()).toBeGreaterThanOrEqual(1);
    expect(model).toHaveBeenCalledTimes(1);
    expect((await pool().query("select notified_at from pronto_ai_gaps where client_id=$1", [client])).rows[0].notified_at).not.toBeNull();
  });

  it("lets the owner answer a gap with a confirmed rule, or dismiss it", async () => {
    const insert = async (summary: string) => (await pool().query(
      "insert into pronto_ai_gaps(client_id,summary,customer_count,question_count,first_seen,last_seen,notified_at) values($1,$2,2,2,now(),now(),now()) returning id",
      [client, summary])).rows[0].id as string;
    const pets = await insert("Whether pets are allowed"), parking = await insert("Parking");
    enterTenantContext(user);
    const listed = await (prontoAiTools.find((t) => t.name === "list_gaps") as ReadTool).run({ clientId: client, user }, {}) as { gaps: { id: string }[] };
    expect(listed.gaps.map((g) => g.id).sort()).toEqual([pets, parking].sort());
    await pool().query("insert into selfserve_settings(client_id) values($1) on conflict do nothing", [client]);
    await runWriteTool(user, "add_rule", { text: "Dogs are welcome on the terrace.", gap_id: pets });
    expect(await runWriteTool(user, "dismiss_gap", { id: parking })).toMatch(/won’t raise/);
    const statuses = (await pool().query("select id,status from pronto_ai_gaps where client_id=$1", [client])).rows;
    expect(Object.fromEntries(statuses.map((r) => [r.id, r.status]))).toEqual({ [pets]: "resolved", [parking]: "dismissed" });
    await expect(runWriteTool(user, "dismiss_gap", { id: parking })).rejects.toThrow(/no longer open/);
  });
});
