import { randomUUID } from "node:crypto";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { getPool } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { anonymiseText, exportConversationLog } from "@/lib/conversation-log-export";

describe("anonymiseText", () => {
  it("replaces contact details and the customer's own name and handle", () => {
    expect(
      anonymiseText("Hi I'm Jasmine Tan (@jas.tan), email jas@example.com or +65 9123 4567. Ask @someone", [
        "Jasmine Tan",
        "jas.tan",
      ]),
    ).toBe("Hi I'm [customer] ([customer]), email [email] or [phone]. Ask [handle]");
  });
});

const dbDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
dbDescribe("conversation log export", () => {
  let client: string, operator: string;
  beforeEach(async () => {
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
    enterTenantContext({ role: "operator", clientId: null });
    client = randomUUID();
    operator = randomUUID();
    const channel = randomUUID(), conversation = randomUUID(), handed = randomUUID();
    const pool = getPool();
    await pool.query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Log Fixture',$1::text,'fnb','x')", [client]);
    await pool.query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@ops.invalid','Ops','operator','!')", [operator]);
    await pool.query("insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','IG','active')", [channel, client]);
    await pool.query(
      "insert into conversations(id,client_id,channel_id,external_thread_id,customer_name,customer_handle,status) values($1,$3,$4,'t1','Jasmine Tan','jas.tan','active'),($2,$3,$4,'t2',null,null,'escalated')",
      [conversation, handed, client, channel]);
    const message = randomUUID();
    await pool.query(
      `insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body,created_at) values
       ($1,$2,$3,$4,'m1','customer','Hi, Jasmine Tan here, call 91234567. Open Monday?',now()-interval '2 minutes'),
       (gen_random_uuid(),$2,$3,$4,'m2','agent','Yes, we open at 10am on Mondays.',now()-interval '1 minute'),
       (gen_random_uuid(),$2,$3,$5,'m3','customer','Can you host my wedding?',now())`,
      [message, client, channel, conversation, handed]);
    await pool.query(
      "insert into escalations(client_id,conversation_id,message_id,reason_code,reason_detail,confidence) select $1,$2,id,'selfserve_handover','x',1 from messages where conversation_id=$2",
      [client, handed]);
    await pool.query(
      "insert into agent_usage_events(client_id,conversation_id,provider,model,operation,input_tokens,output_tokens,estimated_cost_usd) values($1,$2,'groq','m','generation',100,20,0.0012)",
      [client, conversation]);
  });

  it("exports anonymised Markdown with outcomes and cost, and audits the reason", async () => {
    const actor = { userId: operator, role: "operator" as const, clientId: null, name: "Ops", email: "ops@ops.invalid" };
    await expect(exportConversationLog(actor, { clientId: client, reason: "short" })).rejects.toThrow();
    const log = await exportConversationLog(actor, { clientId: client, days: "30", reason: "Monthly pricing review" });
    expect(log.conversations).toBe(2);
    expect(log.markdown).toContain("# Pronto conversation log: Log Fixture");
    expect(log.markdown).toContain("Customer: Hi, [customer] here, call [phone]. Open Monday?");
    expect(log.markdown).toContain("Pronto: Yes, we open at 10am on Mondays.");
    expect(log.markdown).toContain("Outcome: Pronto answered");
    expect(log.markdown).toContain("Outcome: Handed over; no team reply recorded");
    expect(log.markdown).toContain("Handover reasons: Matches one of your business rules 1");
    expect(log.markdown).toContain("est. US$0.0012");
    expect(log.markdown).not.toMatch(/Jasmine|jas\.tan|91234567/);
    const audit = await getPool().query(
      "select metadata from audit_logs where client_id=$1 and action='support.conversation_log_exported'", [client]);
    expect(audit.rows).toEqual([{ metadata: expect.objectContaining({ reason: "Monthly pricing review", conversations: 2, days: 30 }) }]);
  });
});
