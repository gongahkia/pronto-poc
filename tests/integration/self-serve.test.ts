import * as email from "@/lib/channels/email";
import * as dispatch from "@/lib/channels/dispatch";
import { selfServeAlert } from "@/lib/self-serve/alerts";
import { encryptedChannelCredentialValues } from "@/lib/channels/credentials";
// @vitest-environment node
import { randomUUID } from "node:crypto";
import {
  beforeEach,
  afterEach,
  afterAll,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { getPool, query } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import {
  initializeSelfServe,
  snapshot,
  editRule,
  removeRule,
  removeSource,
  saveVoice,
} from "@/lib/self-serve/store";
import { addSource, updateSettings } from "@/lib/self-serve/settings";
import {
  processSelfServeJobs,
  claimJob,
  updateJob,
  validateExtractedRules,
  partitionExtractedRules,
} from "@/lib/self-serve/jobs";
import { runtimeConfig, selfServeKnowledge } from "@/lib/self-serve/runtime";
import {
  createVoiceSession,
  addVoiceReply,
  selectSpeaker,
  analyseUpload,
  voiceSession,
  discardVoice,
} from "@/lib/self-serve/voice";
import {
  recordNativeOwnerReply,
  instagramOwnerEchoes,
  whatsAppOwnerEchoes,
} from "@/lib/self-serve/owner-replies";
import { sealFile } from "@/lib/self-serve/files";
import {
  enqueueOutboundMessage,
  flushOutboundMessage,
} from "@/lib/channels/outbox";
import {
  POST as configurationPost,
  GET as configurationGet,
} from "@/app/api/self-serve/[[...path]]/route";
import { createEscalation } from "@/lib/agent/engine";
import { selfServeTriage, triageRules } from "@/lib/self-serve/runtime";
import { PilotModelAllowanceError } from "@/lib/private-pilot";
import { defaultHandoverRules } from "@/lib/self-serve/catalog";
const auth = vi.hoisted(() => ({
  user: null as import("@/lib/auth").SessionUser | null,
}));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getSessionUser: async () => auth.user,
}));
const model = vi.hoisted(() => vi.fn());
// Every self-serve model call (owner jobs and triage) goes through the
// harness's structured path; the canned answers keep their old shape.
vi.mock("@/lib/harness/structured", async (original) => ({
  ...(await original<typeof import("@/lib/harness/structured")>()),
  runStructured: model,
}));
const dbDescribe =
  process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
dbDescribe("self-serve configuration on owned PostgreSQL", () => {
  let client: string, actor: string, channel: string;
  let startingRules: Array<{ text: string; checked: boolean; topic: string; label: string; status: string }>;
  beforeEach(async () => {
    vi.stubEnv("PRONTO_SELF_SERVE_ENABLED", "1");
    enterTenantContext({ role: "operator", clientId: null });
    client = randomUUID();
    actor = randomUUID();
    channel = randomUUID();
    await getPool().query(
      "insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Self Serve Fixture',$1::text,'fnb','Helpful')",
      [client],
    );
    await getPool().query(
      "insert into users(id,client_id,email,name,role,password_hash) values($1::uuid,$2,$1::text||'@fixture.invalid','Owner','client','!')",
      [actor, client],
    );
    await getPool().query(
      "insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'knowledge.approve',$2),($1,$2,'escalation.policy.manage',$2)",
      [client, actor],
    );
    await getPool().query(
      "insert into channels(id,client_id,kind,name,status) values($1,$2,'instagram','Fixture','active')",
      [channel, client],
    );
    await initializeSelfServe(client, actor);
    // A new workspace starts with a few handover rules. Record them for the
    // test that checks them, then start every other test from no rules.
    startingRules = (
      await getPool().query(
        `select r.text,r.checked,r.topic,s.label,s.status from selfserve_rules r join selfserve_sources s on s.id=r.source_id
         where r.client_id=$1 order by r.position`,
        [client],
      )
    ).rows;
    await getPool().query("delete from selfserve_sources where client_id=$1", [client]);
    auth.user = {
      userId: actor,
      clientId: client,
      role: "client",
      name: "Fixture Owner",
      email: actor + "@fixture.invalid",
    };
    model.mockReset();
    model.mockImplementation(async (_client, purpose, _instructions, data) => {
      if (purpose === "rules")
        return {
          model: "canned-test",
          value: {
            rules: data.segments.flatMap((s: { ref: string; text: string }) => [
              {
                text: s.text,
                ref: s.ref,
                topic: "opening_hours",
                evidence: s.text,
              },
            ]),
          },
        };
      if (purpose === "faithfulness")
        return {
          model: "canned-test",
          value: {
            rules: data.rules.map((r: { id: string }) => ({
              id: r.id,
              supported: true,
              reason: "Explicit canned verification.",
            })),
          },
        };
      if (purpose === "conflicts")
        return {
          model: "canned-test",
          value: {
            pairs: data.pairs.map(
              (p: { a: string; b: string; ruleA: string; ruleB: string }) => ({
                a: p.a,
                b: p.b,
                classification:
                  p.ruleA.includes("Closed") !== p.ruleB.includes("Closed")
                    ? "contradicts"
                    : "consistent",
                explanation: "Explicit canned judgement; no external model.",
              }),
            ),
          },
        };
      if (purpose === "voice")
        return {
          model: "canned-test",
          value: {
            notes: [
              "Uses short replies.",
              "Uses lowercase greetings.",
              "Uses gentle, direct wording.",
            ],
          },
        };
      throw new Error("Unexpected fixture model call");
    });
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await getPool().query("delete from clients where id=$1", [client]);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await getPool().end();
  });
  const current = () => snapshot(client);
  it("reports source stages without returning source text or private voice results", async () => {
    const id = randomUUID();
    await addSource(client, actor, { id, type: "text", label: "Policy source", text: "Private source evidence for extraction." });
    expect((await current()).sources[0].progress.stage).toBe("Queued to read source");
    await processSelfServeJobs(client);
    const state = await current();
    expect(state.sources[0].progress).toMatchObject({ stage: "Extracting business rules", completed: 0, total: 1 });
    expect(JSON.stringify(state)).not.toContain("Private source evidence");
    expect(state.sources[0]).not.toHaveProperty("processing_counts");
    await getPool().query("update selfserve_jobs set created_at=now()-interval '2 days' where client_id=$1", [client]);
    expect((await current()).sources[0].progress.jobStatus).toBe("pending");
    expect((await current()).jobs).toHaveLength(0);
  });
  it("saves extracted rules when the allowance runs out and resumes checking after the reset", async () => {
    const id = randomUUID();
    const resetAt = new Date(Date.now() + 60 * 60 * 1000);
    await addSource(client, actor, { id, type: "text", label: "Hours", text: "We open at 10 am on Tuesdays." });
    await processSelfServeJobs(client);
    await processSelfServeJobs(client);
    model.mockRejectedValueOnce(new PilotModelAllowanceError(resetAt));
    await processSelfServeJobs(client);

    const state = await current();
    expect(state.sources[0]).toMatchObject({ status: "processing", error: null, progress: {
      retryAt: resetAt.toISOString(), retryNotice: expect.stringContaining("daily AI allowance"), completed: 1,
    } });
    expect(state.jobs[0]).toMatchObject({ status: "pending", retry_at: resetAt });
    expect(state.rules).toHaveLength(0);
    expect((await query("select attempts from selfserve_jobs where client_id=$1 and target_id=$2", [client, id])).rows[0].attempts).toBe(0);
    expect(await processSelfServeJobs(client)).toMatchObject({ processed: false });
    expect(model).toHaveBeenCalledTimes(2);

    await query("update selfserve_jobs set available_at=now() where client_id=$1 and target_id=$2", [client, id]);
    await processSelfServeJobs(client);
    await processSelfServeJobs(client);
    expect((await current()).sources[0].status).toBe("ready");
    expect((await current()).rules).toHaveLength(1);
    expect(model.mock.calls.map(([, purpose]) => purpose)).toEqual(["rules", "faithfulness", "faithfulness"]);
  });
  it("explains when a source step cannot fit within a full daily allowance", async () => {
    const id = randomUUID();
    await addSource(client, actor, { id, type: "text", label: "Hours", text: "We open at 10 am on Tuesdays." });
    await processSelfServeJobs(client);
    model.mockRejectedValueOnce(new PilotModelAllowanceError(null));
    await processSelfServeJobs(client);
    expect((await current()).sources[0]).toMatchObject({
      status: "failed", error: expect.stringContaining("exceeds the workspace's daily AI allowance"), can_retry: true,
    });
  });
  it("queues preset previews for the real-model job path without activating the preset", async () => {
    const id = randomUUID(), before = (await current()).settings!.voice;
    const context = { params: Promise.resolve({ path: ["preview"] }) };
    const request = (data: unknown) => new Request("http://localhost:3000/api/self-serve/preview", {
      method: "POST", headers: { Origin: "http://localhost:3000", "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    expect((await configurationPost(request({ id, preset_id: "formal" }), context)).status).toBe(200);
    const job = (await getPool().query("select payload from selfserve_jobs where client_id=$1 and target_id=$2", [client, id])).rows[0];
    expect(job.payload.notes).toEqual([expect.stringContaining("polished")]);
    expect((await current()).settings!.voice).toEqual(before);
    expect((await configurationPost(request({ id: randomUUID(), preset_id: "unknown" }), context)).status).toBe(400);
    expect((await configurationPost(request({ id: randomUUID(), preset_id: "formal", notes: ["Other"] }), context)).status).toBe(400);
  });
  async function pump() {
    for (let i = 0; i < 40; i++) {
      const state = await current();
      if (!state.jobs.some((j) => ["pending", "processing"].includes(j.status)))
        return state;
      await processSelfServeJobs(client);
    }
    throw new Error("Fixture did not settle.");
  }
  async function source(text: string) {
    const id = randomUUID();
    await addSource(client, actor, { id, type: "text", label: text, text });
    await pump();
    return id;
  }
  it("shows only this business’s active Instagram inbox without exposing channel secrets", async () => {
    const draft = randomUUID(),
      disabled = randomUUID(),
      otherClient = randomUUID();
    await getPool().query(
      "insert into channels(id,client_id,kind,name,status,settings,credentials,external_id) values($1,$3,'instagram','Demo draft','draft','{}','{}','draft-account'),($2,$3,'instagram','Old account','disabled','{}','{}','disabled-account')",
      [draft, disabled, client],
    );
    await getPool().query(
      'update channels set settings=\'{"verifyToken":"private-verifier"}\',credentials=\'{"accessToken":"private-token"}\' where id=$1 and client_id=$2',
      [channel, client],
    );
    await getPool().query(
      "insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,'Other business',$1::text,'fnb','Helpful')",
      [otherClient],
    );
    try {
      await getPool().query(
        "insert into channels(client_id,kind,name,status) values($1,'instagram','Other inbox','active')",
        [otherClient],
      );
      const state = await current();
      expect(state.instagram).toEqual([
        { id: channel, name: "Fixture", status: "active" },
      ]);
      expect(JSON.stringify(state.instagram)).not.toMatch(
        /private-token|private-verifier|Other inbox|Demo draft/,
      );
    } finally {
      await getPool().query("delete from clients where id=$1", [otherClient]);
    }
  });
  it("requires authentication, CSRF and business permission without accepting a browser-selected tenant", async () => {
    const path = { params: Promise.resolve({ path: ["sources"] }) };
    const id = randomUUID();
    const request = (origin = "http://localhost:3000") =>
      new Request("http://localhost:3000/api/self-serve/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
          id,
          clientId: randomUUID(),
          type: "text",
          label: "Scoped source",
          text: "Open daily.",
        }),
      });
    const owner = auth.user;
    auth.user = null;
    expect((await configurationPost(request(), path)).status).toBe(401);
    auth.user = owner;
    expect(
      (await configurationPost(request("https://other.invalid"), path)).status,
    ).toBe(403);
    expect((await configurationPost(request(), path)).status).toBe(200);
    expect(
      (
        await getPool().query(
          "select client_id from selfserve_sources where id=$1",
          [id],
        )
      ).rows[0].client_id,
    ).toBe(client);
    const session = randomUUID();
    await createVoiceSession(client, actor, session, "conversation");
    await addVoiceReply(client, actor, session, 1, "private fictional phrase");
    await expect(voiceSession(client, randomUUID(), session)).rejects.toThrow(
      /not found/,
    );
    expect(JSON.stringify(await current())).not.toContain(
      "private fictional phrase",
    );
    await getPool().query(
      "delete from staff_permission_grants where client_id=$1 and user_id=$2 and permission='knowledge.approve'",
      [client, actor],
    );
    expect(
      (
        await configurationGet(
          new Request("http://localhost:3000/api/self-serve"),
          { params: Promise.resolve({ path: [] }) },
        )
      ).status,
    ).toBe(403);
  });
  it("publishes only checked rules, withholds both conflicting alternatives and preserves other facts", async () => {
    const id = randomUUID();
    await addSource(client, actor, {
      id,
      type: "text",
      label: "Hours",
      text: "Open every day.",
    });
    expect((await current()).rules).toHaveLength(0);
    await pump();
    expect((await current()).rules).toEqual([
      expect.objectContaining({ live: true, text: "Open every day." }),
    ]);
    await source("Closed Saturdays.");
    const state = await current();
    expect(state.conflicts).toHaveLength(1);
    expect(state.rules.every((r) => !r.live)).toBe(true);
    expect((await runtimeConfig(client))!.rules).toHaveLength(0);
    await removeRule(
      client,
      actor,
      String(state.rules[0].id),
      state.settings!.version,
      true,
    );
    const after = await current();
    expect(after.conflicts).toHaveLength(0);
    expect(after.rules).toHaveLength(1);
    expect(after.rules[0].live).toBe(true);
  });
  it("withholds a source when independent verification rejects a lost negation", async () => {
    const original = model.getMockImplementation()!;
    model.mockImplementation(async (...args) => {
      if (args[1] === "rules")
        return {
          model: "canned-test",
          value: {
            rules: [
              {
                text: "Open Saturdays.",
                ref: "your text",
                topic: "opening_hours",
                evidence: "Not open Saturdays.",
              },
            ],
          },
        };
      if (args[1] === "faithfulness")
        return {
          model: "canned-test",
          value: {
            rules: args[3].rules.map((r: { id: string }) => ({
              id: r.id,
              supported: false,
              reason: "The rule reverses a negation.",
            })),
          },
        };
      return original(...args);
    });
    await source("Not open Saturdays.");
    const state = await current();
    expect(state.rules).toHaveLength(0);
    expect(state.sources[0].status).toBe("failed");
  });
  it("compares differently tagged rules without lexical pruning in a larger workspace", async () => {
    const old = randomUUID();
    await getPool().query(
      "insert into selfserve_sources(id,client_id,type,label,status) values($1,$2,'text','Existing policies','ready')",
      [old, client],
    );
    await getPool().query(
      "insert into selfserve_rules(client_id,source_id,text,ref,topic,position,checked) select $1,$2,'Other policy '||n,'your text','other_topic',n,true from generate_series(1,200) n",
      [client, old],
    );
    await getPool().query(
      "insert into selfserve_rules(client_id,source_id,text,ref,topic,position,checked) values($1,$2,'Closed Saturdays.','your text','operating_days',201,true)",
      [client, old],
    );
    await source("Open every day.");
    const state = await current();
    expect(state.conflicts).toHaveLength(1);
    expect(state.rules.find((r) => r.text === "Open every day.")!.live).toBe(
      false,
    );
    expect(
      model.mock.calls
        .filter((call) => call[1] === "conflicts")
        .flatMap((call) => call[3].pairs)
        .some((pair) => [pair.ruleA, pair.ruleB].includes("Closed Saturdays.")),
    ).toBe(true);
  });
  it("retains conflicts during edit and only resolves after rechecking", async () => {
    await source("Open every day.");
    await source("Closed Saturdays.");
    let state = await current();
    const rule = state.rules.find((r) => String(r.text).startsWith("Closed"))!;
    await editRule(
      client,
      actor,
      String(rule.id),
      "Open Saturdays.",
      state.settings!.version,
    );
    state = await current();
    expect(state.conflicts).toHaveLength(1);
    expect(state.rules.find((r) => r.id === rule.id)!.checked).toBe(false);
    await pump();
    state = await current();
    expect(state.conflicts).toHaveLength(0);
    expect(state.rules.every((r) => r.live)).toBe(true);
  });
  it("starts a new workspace with checked handover rules the owner can edit like any other", async () => {
    expect(startingRules.map((r) => r.text)).toEqual(defaultHandoverRules);
    expect(startingRules.every((r) => r.checked && r.topic === "handover" && r.label === "Handover rules" && r.status === "ready")).toBe(true);
    expect(model).not.toHaveBeenCalled();
  });
  it("rejects stale settings and unverified alert destinations", async () => {
    const initial = (await current()).settings!;
    await saveVoice(client, actor, {
      version: initial.version,
      mode: "preset",
      preset_id: "playful",
    });
    await expect(
      saveVoice(client, actor, {
        version: initial.version,
        mode: "preset",
        preset_id: "formal",
      }),
    ).rejects.toThrow(/changed/);
    await expect(
      updateSettings(client, actor, {
        version: initial.version,
        owner_email_alerts: true,
      }),
    ).rejects.toThrow(/changed/);
    await expect(
      updateSettings(client, actor, {
        version: (await current()).settings!.version,
        dos_and_donts: "- Always hand over wedding enquiries.",
      }),
    ).rejects.toThrow(/Choose settings/);
    await expect(
      updateSettings(client, actor, {
        version: (await current()).settings!.version,
        alerts: {
          whatsapp_enabled: true,
          whatsapp_number: "+6599999999",
          email_enabled: false,
          email_address: "",
        },
      }),
    ).rejects.toThrow(/verify/);
  });
  it("hands over by business rule and skips the model when there are no rules", async () => {
    await getPool().query("update selfserve_settings set enabled=true where client_id=$1", [client]);
    expect(await selfServeTriage(client, "Do you cater weddings?", [])).toBeNull();
    expect(model.mock.calls.filter((call) => call[1] === "triage")).toHaveLength(0);
    const { addCheckedTextRules } = await import("@/lib/self-serve/store");
    await addCheckedTextRules(getPool(), client, "Fixture rules", [
      "We open Tuesday to Sunday, 10am to 10pm.",
      "Never mention our sister outlet.",
      "Always hand over wedding enquiries.",
    ]);
    model.mockImplementationOnce(async (_client, purpose, _instructions, data) => {
      expect(purpose).toBe("triage");
      expect(data.businessRules).toEqual([
        { number: 1, text: "We open Tuesday to Sunday, 10am to 10pm." },
        { number: 2, text: "Never mention our sister outlet." },
        { number: 3, text: "Always hand over wedding enquiries." },
      ]);
      return { model: "canned-test", value: { match: "3", customerIs: "asking_a_question", answeredByRule: "none", ruleAsksForHandover: true, reason: "Wedding catering." } };
    });
    expect(await selfServeTriage(client, "Do you cater weddings?", [])).toMatchObject({
      reasonCode: "selfserve_handover",
      reasonDetail: expect.stringMatching(/^Business rule 3 \(Always hand over wedding enquiries\.\): /),
    });
    model.mockImplementationOnce(async () => ({ model: "canned-test", value: { match: "9", customerIs: "asking_a_question", answeredByRule: "none", ruleAsksForHandover: true, reason: "?" } }));
    await expect(selfServeTriage(client, "Hello", [])).rejects.toThrow(/Invalid handover/);
  });
  it("sends triage the rules most relevant to the message when there are too many to send", async () => {
    await getPool().query("update selfserve_settings set enabled=true where client_id=$1", [client]);
    const { addCheckedTextRules } = await import("@/lib/self-serve/store");
    const filler = Array.from({ length: 60 }, (_, i) => `Dish ${i} is a set lunch item served with rice and a drink, ${"x".repeat(120)}.`);
    await addCheckedTextRules(getPool(), client, "Menu", filler);
    await addCheckedTextRules(getPool(), client, "Handover", ["Always hand over wedding enquiries."]);
    const config = (await runtimeConfig(client))!;
    const picked = await triageRules(client, config.rules, "wedding enquiries");
    expect(picked.reduce((n, r) => n + r.content.length, 0)).toBeLessThanOrEqual(8000);
    expect(picked[0].content).toBe("Always hand over wedding enquiries.");
    expect(picked.length).toBeLessThan(config.rules.length);
  });
  it("keeps custom notes while switching presets and validates the private voice session", async () => {
    let state = await current();
    await saveVoice(client, actor, {
      version: state.settings!.version,
      mode: "custom",
      custom_origin: "existing",
      custom_notes: ["Short and warm."],
    });
    state = await current();
    await saveVoice(client, actor, {
      version: state.settings!.version,
      mode: "preset",
      preset_id: "formal",
    });
    state = await current();
    expect(state.settings!.voice).toMatchObject({
      mode: "preset",
      preset_id: "formal",
      custom_notes: ["Short and warm."],
    });
    await expect(
      saveVoice(client, actor, {
        version: state.settings!.version,
        mode: "custom",
        custom_origin: "conversation",
        custom_notes: ["New note."],
        sessionId: randomUUID(),
      }),
    ).rejects.toThrow(/no longer ready/);
  });
  it("uses lease tokens to reject a late processing attempt and cancels deleted sources", async () => {
    const id = randomUUID();
    await addSource(client, actor, {
      id,
      type: "text",
      label: "Pending",
      text: "Open daily.",
    });
    const old = (await claimJob(client))!;
    await getPool().query(
      "update selfserve_jobs set lease_until=now()-interval '1 second' where id=$1",
      [old.id],
    );
    const next = (await claimJob(client))!;
    expect(next.lease_token).not.toBe(old.lease_token);
    await updateJob(old, { bad: true }, "ready");
    expect(
      (
        await getPool().query("select status from selfserve_jobs where id=$1", [
          old.id,
        ])
      ).rows[0].status,
    ).toBe("processing");
    const state = await current();
    await removeSource(client, actor, id, state.settings!.version);
    await updateJob(next, null, "pending");
    await pump();
    expect((await current()).rules).toHaveLength(0);
  });
  it("persists three ordered training rounds and rejects customer-side export analysis", async () => {
    const id = randomUUID();
    await createVoiceSession(client, actor, id, "conversation");
    await expect(addVoiceReply(client, actor, id, 2, "hello")).rejects.toThrow(
      /Reload/,
    );
    await addVoiceReply(client, actor, id, 1, "hey there");
    await addVoiceReply(client, actor, id, 1, "hey there");
    await addVoiceReply(client, actor, id, 2, "our team can check");
    await addVoiceReply(client, actor, id, 3, "sorry to hear this");
    await pump();
    expect(await voiceSession(client, actor, id)).toMatchObject({
      status: "ready",
      draft_notes: [
        "Uses short replies.",
        "Uses lowercase greetings.",
        "Uses gentle, direct wording.",
      ],
    });
    const upload = randomUUID();
    const raw =
      "[20/11/26, 10:00] Customer: Can I book?\n[20/11/26, 10:01] Business: hey! let me check for you +6591234567";
    await createVoiceSession(
      client,
      actor,
      upload,
      "upload",
      sealFile({
        name: "samples",
        type: "json",
        data: JSON.stringify([
          {
            name: "chat.txt",
            type: "text/plain",
            data: Buffer.from(raw).toString("base64"),
          },
        ]),
      }),
    );
    await pump();
    await expect(
      analyseUpload(client, actor, upload, "Business", raw),
    ).rejects.toThrow(/Select/);
    const selected = await selectSpeaker(client, actor, upload, "Business");
    expect(selected.review_text).not.toContain("Can I book");
    expect(selected.review_text).not.toContain("91234567");
    await analyseUpload(
      client,
      actor,
      upload,
      "Business",
      selected.review_text!,
    );
    await discardVoice(client, actor, upload);
    await pump();
    expect(await voiceSession(client, actor, upload)).toMatchObject({
      status: "discarded",
      review_text: null,
    });
  });
  it("enforces tenant scope for the new tables and never falls back to old knowledge", async () => {
    await source("Opening hours 10am to 10pm.");
    expect((await selfServeKnowledge(client, "Opening hours", 5))!.length).toBe(
      1,
    );
    enterTenantContext({ role: "client", clientId: randomUUID() });
    await expect(
      query("select * from selfserve_settings where client_id=$1", [client]),
    ).rejects.toThrow();
    await expect(
      query("select * from selfserve_rules where client_id=$1", [client]),
    ).rejects.toThrow();
  });
  it("purges an expired private session and suppresses replies from an older configuration", async () => {
    const id = randomUUID();
    await createVoiceSession(client, actor, id, "conversation");
    await addVoiceReply(client, actor, id, 1, "private fictional sample");
    await getPool().query(
      "update selfserve_voice_sessions set expires_at=now()-interval '1 second' where id=$1",
      [id],
    );
    expect(await voiceSession(client, actor, id)).toMatchObject({
      status: "discarded",
      replies: [],
      review_text: null,
      draft_notes: [],
    });
    const conv = randomUUID();
    await getPool().query(
      "insert into conversations(id,client_id,channel_id,external_thread_id) values($1,$2,$3,'customer')",
      [conv, client, channel],
    );
    const outbound = await enqueueOutboundMessage(
      { query },
      {
        clientId: client,
        channelId: channel,
        conversationId: conv,
        externalThreadId: "customer",
        body: "Old reply",
        idempotencyKey: "stale-" + conv,
        metadata: { purpose: "agent_answer", selfServeVersion: "0" },
      },
    );
    expect(
      await flushOutboundMessage(outbound.id, { clientId: client }),
    ).toMatchObject({ status: "skipped" });
    expect(
      (
        await getPool().query(
          "select status from outbound_messages where id=$1",
          [outbound.id],
        )
      ).rows[0].status,
    ).toBe("suppressed");
  });
  it("sends staff email directly and retries only the failed alert destination", async () => {
    const emailSend = vi
      .spyOn(email, "sendEmail")
      .mockResolvedValue({ messageId: "fixture-email-alert" });
    const whatsappSend = vi
      .spyOn(dispatch, "sendChannelText")
      .mockRejectedValueOnce(new Error("Fixture failure before acceptance"))
      .mockResolvedValue({ providerMessageId: "fixture-wa-alert" });
    const conv = randomUUID(),
      message = randomUUID();
    await getPool().query(
      "insert into conversations(id,client_id,channel_id,external_thread_id) values($1,$2,$3,'customer')",
      [conv, client, channel],
    );
    await getPool().query(
      "insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body) values($1,$2,$3,$4,'alert-incoming','customer','Need help')",
      [message, client, channel, conv],
    );
    await getPool().query(
      "insert into staff_permission_grants(client_id,user_id,permission,granted_by) values($1,$2,'conversation.respond',$2)",
      [client, actor],
    );
    for (const [kind, destination] of [
      ["email", "owner@fixture.invalid"],
      ["whatsapp", "+6599999999"],
    ]) {
      const e = encryptedChannelCredentialValues({
        provider: kind === "email" ? "postmark" : "cloud",
        apiKey: "fixture-not-live",
        fromAddress: "business@fixture.invalid",
      });
      await getPool().query(
        "insert into channels(id,client_id,kind,name,status,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag) values($1,$2,$3,'Alert fixture','active',$4,$5,$6)",
        [randomUUID(), client, kind, e.encryptedCredentials, e.nonce, e.tag],
      );
      await getPool().query(
        "insert into staff_notification_destinations(client_id,kind,destination,recipient_user_id,verified_at,enabled) values($1,$2,$3,$4,now(),true)",
        [client, kind, destination, actor],
      );
    }
    const settings = (await current()).settings!;
    await updateSettings(client, actor, {
      version: settings.version,
      alerts: {
        email_enabled: true,
        email_address: "owner@fixture.invalid",
        whatsapp_enabled: true,
        whatsapp_number: "+6599999999",
      },
    });
    const escalation = await createEscalation({
      clientId: client,
      channelId: channel,
      conversationId: conv,
      customerMessageId: message,
      customerMessage: "Need help",
      reasonCode: "unknown",
      reasonDetail: "Fixture",
      confidence: 1,
    });
    expect(
      await selfServeAlert(escalation.escalationId!, client),
    ).toMatchObject({ status: "failed" });
    expect(
      await selfServeAlert(escalation.escalationId!, client),
    ).toMatchObject({ status: "sent" });
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect(emailSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@fixture.invalid",
        subject: "Pronto handover",
      }),
    );
    expect(whatsappSend).toHaveBeenCalledTimes(2);
    expect(
      await selfServeAlert(escalation.escalationId!, client, "reminder"),
    ).toMatchObject({ status: "skipped" });
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "protected-demo");
    expect(
      await selfServeAlert(escalation.escalationId!, client),
    ).toMatchObject({ status: "skipped" });
    expect(emailSend).toHaveBeenCalledTimes(1);
  });
  it("creates silent paused handovers, resumes only a fresh native reply, and keeps old work skipped", async () => {
    const conv = randomUUID(),
      message = randomUUID();
    await getPool().query(
      "insert into conversations(id,client_id,channel_id,external_thread_id) values($1,$2,$3,'customer')",
      [conv, client, channel],
    );
    await getPool().query(
      "insert into messages(id,client_id,channel_id,conversation_id,external_message_id,sender_role,body) values($1,$2,$3,$4,'incoming','customer','I need help')",
      [message, client, channel, conv],
    );
    await createEscalation({
      clientId: client,
      channelId: channel,
      conversationId: conv,
      customerMessageId: message,
      customerMessage: "I need help",
      reasonCode: "unknown",
      reasonDetail: "Unknown rule",
      confidence: 1,
      handoffReply: { body: "Should not be sent", metadata: {} },
    });
    expect(
      (
        await getPool().query(
          "select status,ai_should_respond from conversations where id=$1",
          [conv],
        )
      ).rows[0],
    ).toMatchObject({ status: "escalated", ai_should_respond: false });
    expect(
      (
        await getPool().query(
          "select id from messages where conversation_id=$1 and sender_role='agent'",
          [conv],
        )
      ).rowCount,
    ).toBe(0);
    const queued = await enqueueOutboundMessage(
      { query },
      {
        clientId: client,
        channelId: channel,
        conversationId: conv,
        externalThreadId: "customer",
        body: "Older queued AI reply",
        idempotencyKey: "old-native-" + conv,
        metadata: {
          purpose: "agent_answer",
          customerMessageId: message,
          selfServeVersion: (await current()).settings!.version,
        },
      },
    );
    const echo = {
      messageId: "native-owner",
      threadId: "customer",
      body: "I can help.",
      occurredAt: new Date(Date.now() - 60000),
    };
    expect(
      await recordNativeOwnerReply({ id: channel, client_id: client }, echo),
    ).toBe(false);
    echo.occurredAt = new Date(Date.now() + 100);
    expect(
      await recordNativeOwnerReply({ id: channel, client_id: client }, echo),
    ).toBe(true);
    expect(
      await recordNativeOwnerReply({ id: channel, client_id: client }, echo),
    ).toBe(false);
    expect(
      (
        await getPool().query("select status from conversations where id=$1", [
          conv,
        ])
      ).rows[0].status,
    ).toBe("active");
    expect(
      await flushOutboundMessage(queued.id, { clientId: client }),
    ).toMatchObject({ status: "skipped" });
    expect(
      (
        await getPool().query(
          "select status from outbound_messages where id=$1",
          [queued.id],
        )
      ).rows[0].status,
    ).toBe("suppressed");
  });
  const customerTurn = async (id: string, thread: string) => {
    const { ingestInboundMessage } = await import("@/lib/channels/inbox");
    return ingestInboundMessage({ channelId: channel, channelKind: "instagram", externalMessageId: id,
      externalThreadId: thread, customerHandle: thread, text: "What time do you open?", raw: {},
      occurredAt: new Date().toISOString() });
  };
  const fixtureAnswers = async () => {
    const engine = await import("@/lib/agent/engine");
    return vi.spyOn(engine, "runAgentForMessage").mockImplementation(async (input) => {
      const version = (await current()).settings!.version;
      await query(`insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body,metadata)
        values($1,$2,$3,$4,'agent',$5,$6) on conflict(channel_id,external_message_id) do update set external_message_id=excluded.external_message_id`,
        [input.clientId, input.channelId, input.conversationId, "agent-" + input.customerMessageId, "Answer for revision " + version,
          { customerMessageId: input.customerMessageId, generationMode: "real", responseProvider: "fixture", selfServeVersion: version }]);
      return { action: "answered", responseText: "fixture", reasonCode: "fixture", reasonDetail: "Offline fixture",
        confidence: 1, citedChunks: [] };
    });
  };
  it("pauses AI after a native owner reply in an AI-owned chat and resumes only after the quiet period", async () => {
    const { processInboundJob } = await import("@/lib/channels/inbox-worker");
    const generation = await fixtureAnswers();
    const first = await customerTurn("quiet-1", "quiet-customer");
    expect(await processInboundJob({ jobId: first.jobId })).toMatchObject({ outcome: "answered" });
    expect(await recordNativeOwnerReply({ id: channel, client_id: client },
      { messageId: "quiet-owner", threadId: "quiet-customer", body: "Owner here", occurredAt: new Date() })).toBe(true);
    expect((await getPool().query("select status,ai_should_respond from conversations where id=$1",
      [first.conversationId])).rows[0]).toEqual({ status: "active", ai_should_respond: false });
    // The queued AI answer for the earlier turn is not sent over the owner.
    const queued = (await getPool().query<{ id: string }>("select id from outbound_messages where client_id=$1", [client])).rows[0];
    expect(await flushOutboundMessage(queued.id, { clientId: client })).toMatchObject({ status: "skipped" });
    const during = await customerTurn("quiet-2", "quiet-customer");
    expect(await processInboundJob({ jobId: during.jobId })).toMatchObject({ outcome: "skipped" });
    // After the owner has been quiet for the configured period, a new turn reaches the AI.
    await getPool().query("update selfserve_owner_replies set occurred_at=now()-interval '31 minutes' where client_id=$1", [client]);
    const after = await customerTurn("quiet-3", "quiet-customer");
    expect(await processInboundJob({ jobId: after.jobId })).toMatchObject({ outcome: "answered" });
    expect(generation).toHaveBeenCalledTimes(2);
    expect((await getPool().query("select status from inbound_jobs where id=$1", [during.jobId])).rows[0].status).toBe("skipped");
  });
  it("regenerates a reply once after a configuration change, then hands over instead of dropping it", async () => {
    const { processInboundJob } = await import("@/lib/channels/inbox-worker");
    const generation = await fixtureAnswers();
    const turn = await customerTurn("config-1", "config-customer");
    expect(await processInboundJob({ jobId: turn.jobId })).toMatchObject({ outcome: "answered" });
    const outbox = () => getPool().query<{ id: string; status: string; body: string; idempotency_key: string }>(
      "select id,status,body,idempotency_key from outbound_messages where client_id=$1 order by created_at,id", [client]);
    const bump = () => getPool().query("update selfserve_settings set version=version+1 where client_id=$1", [client]);
    await bump();
    const stale = (await outbox()).rows[0];
    expect(await flushOutboundMessage(stale.id, { clientId: client })).toMatchObject({ status: "skipped" });
    expect((await getPool().query("select status from inbound_jobs where id=$1", [turn.jobId])).rows[0].status).toBe("pending");
    expect((await getPool().query("select metadata->>'answerRegenerations' n from messages where id=$1", [turn.messageId])).rows[0].n).toBe("1");
    expect(await processInboundJob({ jobId: turn.jobId })).toMatchObject({ outcome: "answered" });
    expect(generation).toHaveBeenCalledTimes(2);
    const regenerated = (await outbox()).rows;
    expect(regenerated).toEqual([
      expect.objectContaining({ id: stale.id, status: "suppressed" }),
      expect.objectContaining({ status: "pending", idempotency_key: "agent-answer:" + turn.messageId,
        body: "Answer for revision " + (await current()).settings!.version }),
    ]);
    // A second change does not loop: the reply is withheld and a person is flagged silently.
    await bump();
    expect(await flushOutboundMessage(regenerated[1].id, { clientId: client })).toMatchObject({ status: "skipped" });
    expect((await getPool().query("select reason_code,status,allow_ai_followups from escalations where conversation_id=$1",
      [turn.conversationId])).rows).toEqual([{ reason_code: "configuration_changed", status: "open", allow_ai_followups: false }]);
    expect((await getPool().query("select status from conversations where id=$1", [turn.conversationId])).rows[0].status).toBe("escalated");
    expect((await getPool().query("select status from inbound_jobs where id=$1", [turn.jobId])).rows[0].status).toBe("completed");
    expect((await outbox()).rows.map(row => row.status)).toEqual(["suppressed", "suppressed"]);
  });
});
describe("self-serve extraction and echo boundaries", () => {
  it("rejects invented numeric facts despite a valid evidence quote", () => {
    expect(() =>
      validateExtractedRules(
        [
          {
            text: "Corkage costs S$40.",
            evidence: "Corkage costs S$30.",
            ref: "p. 1",
            topic: "corkage",
          },
        ],
        [{ ref: "p. 1", text: "Corkage costs S$30." }],
      ),
    ).toThrow(/factual value/);
  });
  it("keeps well-quoted rules when another rule from the same source fails its check", () => {
    const segment = { ref: "Sheet1, row 2", text: "Corkage costs S$30. Closed Mondays." };
    const result = partitionExtractedRules(
      [
        { text: "Corkage costs S$30.", evidence: "Corkage costs S$30.", ref: "Sheet1, row 2", topic: "corkage" },
        { text: "Closed Mondays.", evidence: "Closed on Mondays", ref: "Sheet 1 row 2", topic: "opening_days" },
      ],
      [segment],
    );
    expect(result.kept.map((rule) => rule.text)).toEqual(["Corkage costs S$30."]);
    expect(result.dropped).toEqual([expect.objectContaining({ ref: "Sheet 1 row 2" })]);
  });
  it("ignores automation, receipts, edits and mismatched account events", () => {
    const event = {
      sender: { id: "business" },
      recipient: { id: "customer" },
      timestamp: Date.now(),
      message: { is_echo: true, mid: "native", text: "hi" },
    };
    const payload = {
      object: "instagram",
      entry: [
        {
          id: "business",
          messaging: [
            event,
            { ...event, message: { ...event.message, app_id: "our-app" } },
            { ...event, message: { ...event.message, is_echo: false } },
          ],
        },
      ],
    };
    expect(instagramOwnerEchoes(payload, "business", "our-app")).toHaveLength(
      1,
    );
    expect(instagramOwnerEchoes(payload, "other")).toEqual([]);
    expect(
      whatsAppOwnerEchoes(
        {
          object: "whatsapp_business_account",
          entry: [
            {
              changes: [
                {
                  field: "messages",
                  value: {
                    metadata: { phone_number_id: "phone" },
                    statuses: [{ status: "read" }],
                  },
                },
              ],
            },
          ],
        },
        "phone",
      ),
    ).toEqual([]);
  });
});
