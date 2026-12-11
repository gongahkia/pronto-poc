import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { normalizeParsedEmail, parseLocalRfc822 } from "@/lib/channels/email";
import { ingestInboundMessages } from "@/lib/channels/inbox";
import { processInboundJob } from "@/lib/channels/inbox-worker";
import { flushRetryableOutboundMessages } from "@/lib/channels/outbox";
import { flushStaffNotifications } from "@/lib/staff-notifications";
import { saveEscalationPolicy } from "@/lib/staff-configuration";
import { SAMPLE_BISTRO_DEMO_CLIENT_ID, SAMPLE_BISTRO_DEMO_EMAIL_ID, SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS,
  SAMPLE_BISTRO_CHOPE_URL, removeSampleBistroDemo, setupSampleBistroDemo } from "../../scripts/demo/sample-bistro";

// Mailpit is local infrastructure; ordinary CI does not start it or open SMTP sockets.
const localMailDescribe = process.env.PRONTO_RUN_DB_TESTS === "1" &&
  process.env.PRONTO_TEST_LOCAL_MAIL === "1" && process.env.PRONTO_LOCAL_EMAIL_ENABLED === "1"
  ? describe : describe.skip;

localMailDescribe("Sample Bistro customer support email through Mailpit", () => {
  beforeEach(async () => { await removeSampleBistroDemo(); await setupSampleBistroDemo(); });
  afterEach(async () => { vi.unstubAllEnvs(); await removeSampleBistroDemo(); });
  afterAll(async () => { await getPool().end(); });

  async function sendRaw(raw: Buffer) {
    const parsed = await parseLocalRfc822(raw);
    const normalized = await normalizeParsedEmail(SAMPLE_BISTRO_DEMO_EMAIL_ID, parsed, SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS);
    expect(normalized).toHaveLength(1);
    return ingestInboundMessages(normalized);
  }

  async function mailpitMessages(): Promise<Array<{ Subject: string; MessageID: string; To: Array<{ Address: string }> }>> {
    const body = await new Promise<string>((resolve, reject) => {
      http.get("http://127.0.0.1:8025/api/v1/messages", (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      }).on("error", reject);
    });
    return (JSON.parse(body) as { messages: Array<{ Subject: string; MessageID: string; To: Array<{ Address: string }> }> }).messages;
  }

  it("ingests RFC822, answers from tenant RAG, queues and delivers via real loopback SMTP", async () => {
    const fixture = await readFile("tests/fixtures/sample-bistro-hours.eml");
    const raw = Buffer.from(fixture.toString("utf8").replace("sample-bistro-hours-1", `sample-bistro-hours-${randomUUID()}`));
    const first = await sendRaw(raw);
    const second = await sendRaw(raw);
    expect(first.accepted).toBe(1);
    expect(second.duplicates).toBe(1);
    const job = await getPool().query<{ id: string }>(
      "select id from inbound_jobs where client_id = $1 and channel_id = $2", [SAMPLE_BISTRO_DEMO_CLIENT_ID, SAMPLE_BISTRO_DEMO_EMAIL_ID]);
    expect(job.rows).toHaveLength(1);
    expect(await processInboundJob({ jobId: job.rows[0].id })).toMatchObject({ outcome: "answered" });
    const queued = await getPool().query<{ body: string; status: string }>(
      "select body, status from outbound_messages where client_id = $1 and channel_id = $2",
      [SAMPLE_BISTRO_DEMO_CLIENT_ID, SAMPLE_BISTRO_DEMO_EMAIL_ID]);
    expect(queued.rows[0].body).toContain("10:00pm");
    await flushRetryableOutboundMessages();
    const sent = (await mailpitMessages()).find((message) => message.To.some((to) =>
      to.Address === "customer@example.test"));
    expect(sent).toBeTruthy();
    const reply = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <reply-${randomUUID()}@example.test>\r\nIn-Reply-To: <${sent?.MessageID}>\r\n` +
      `Subject: Re: Opening hours\r\n\r\nThanks, and what about tomorrow?`);
    await sendRaw(reply);
    const conversations = await getPool().query<{ count: string }>(
      "select count(*) from conversations where client_id = $1 and channel_id = $2",
      [SAMPLE_BISTRO_DEMO_CLIENT_ID, SAMPLE_BISTRO_DEMO_EMAIL_ID]);
    expect(conversations.rows[0].count).toBe("1");
  });

  it("threads a same-customer reply and isolates a different sender", async () => {
    const id = randomUUID();
    const raw = (sender: string, mid: string, replyTo?: string) => Buffer.from(
      `From: ${sender}\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\nMessage-ID: <${mid}@example.test>\r\n` +
      (replyTo ? `In-Reply-To: <${replyTo}@example.test>\r\n` : "") +
      `Subject: Hours\r\n\r\nWhen do you close?`);
    await sendRaw(raw("alice@example.test", id));
    await sendRaw(raw("alice@example.test", `${id}-reply`, id));
    await sendRaw(raw("bob@example.test", `${id}-wrong`, id));
    const rows = await getPool().query<{ customer_handle: string; external_thread_id: string }>(
      "select customer_handle, external_thread_id from conversations where client_id = $1 and channel_id = $2 order by customer_handle",
      [SAMPLE_BISTRO_DEMO_CLIENT_ID, SAMPLE_BISTRO_DEMO_EMAIL_ID]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0].external_thread_id).toBe(`alice@example.test:${id}@example.test`);
    expect(rows.rows[1].external_thread_id).toBe(`bob@example.test:${id}-wrong@example.test`);
  });

  it("retries a definite pre-send local SMTP outage after the sandbox returns", async () => {
    const raw = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <retry-${randomUUID()}@example.test>\r\nSubject: Hours\r\n\r\nWhat time do you close?`);
    await sendRaw(raw);
    const job = await getPool().query<{ id: string }>(
      "select id from inbound_jobs where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(await processInboundJob({ jobId: job.rows[0].id })).toMatchObject({ outcome: "answered" });
    vi.stubEnv("PRONTO_LOCAL_SMTP_PORT", "11025");
    await flushRetryableOutboundMessages();
    const failed = await getPool().query<{ status: string; attempt_count: number }>(
      "select status, attempt_count from outbound_messages where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(failed.rows[0]).toMatchObject({ status: "failed", attempt_count: 1 });
    vi.stubEnv("PRONTO_LOCAL_SMTP_PORT", "1025");
    await flushRetryableOutboundMessages();
    const sent = await getPool().query<{ status: string; attempt_count: number }>(
      "select status, attempt_count from outbound_messages where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(sent.rows[0]).toMatchObject({ status: "sent", attempt_count: 2 });
  });

  it("answers an email booking request with the configured Chope link, without a booking claim", async () => {
    const raw = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <booking-${randomUUID()}@example.test>\r\nSubject: Booking\r\n\r\n` +
      `Can I book a table for 2 on 2099-10-12 at 7pm?`);
    await sendRaw(raw);
    const job = await getPool().query<{ id: string }>(
      "select id from inbound_jobs where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(await processInboundJob({ jobId: job.rows[0].id })).toMatchObject({ outcome: "answered" });
    const outbound = await getPool().query<{ body: string }>(
      "select body from outbound_messages where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(outbound.rows[0].body).toContain(SAMPLE_BISTRO_CHOPE_URL);
    expect(outbound.rows[0].body).toContain("I cannot confirm a reservation here");
    expect(outbound.rows[0].body).not.toContain("A table appears available");
  });

  it("withholds the disputed weekend cutoff and creates a source-linked review item", async () => {
    const raw = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <cutoff-${randomUUID()}@example.test>\r\nSubject: Reservation cutoff\r\n\r\n` +
      `What is the weekend reservation cutoff?`);
    await sendRaw(raw);
    const job = (await getPool().query<{ id: string }>("select id from inbound_jobs where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0];
    expect(await processInboundJob({ jobId: job.id })).toMatchObject({ outcome: "escalated" });
    const review = (await getPool().query<{ reason_code: string; source_references: Array<{ conflictingClaims: unknown[] }> }>(
      "select reason_code,source_references from knowledge_review_items where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0];
    expect(review.reason_code).toBe("knowledge_conflict");
    expect(review.source_references[0].conflictingClaims).toHaveLength(2);
    const outbound = (await getPool().query<{ body: string }>(
      "select body from outbound_messages where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0].body;
    expect(outbound).not.toMatch(/5:30|6:00/);
    expect((await getPool().query("select status from conversations where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0].status).toBe("escalated");
  });

  it("escalates unsupported content, notifies the local operator, and pauses AI", async () => {
    const id = randomUUID();
    const raw = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <${id}@example.test>\r\nSubject: Private request\r\n` +
      `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="x"\r\n\r\n` +
      `--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="private.bin"\r\n\r\nabc\r\n--x--\r\n`);
    await sendRaw(raw);
    const first = await getPool().query<{ id: string }>("select id from inbound_jobs where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(await processInboundJob({ jobId: first.rows[0].id })).toMatchObject({ outcome: "escalated" });
    await flushRetryableOutboundMessages();
    await flushStaffNotifications(25, SAMPLE_BISTRO_DEMO_CLIENT_ID);
    const messages = await mailpitMessages();
    expect(messages.some((message) => message.To.some((to) => to.Address === "operator@sample-bistro-demo.test"))).toBe(true);
    const followup = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <${id}-followup@example.test>\r\nIn-Reply-To: <${id}@example.test>\r\n` +
      `Subject: Re: Private request\r\n\r\nAny update?`);
    await sendRaw(followup);
    const jobs = await getPool().query<{ id: string }>("select id from inbound_jobs where client_id = $1 order by created_at", [SAMPLE_BISTRO_DEMO_CLIENT_ID]);
    expect(await processInboundJob({ jobId: jobs.rows[1].id })).toMatchObject({ outcome: "skipped" });
    const count = await getPool().query<{ count: string }>(
      "select count(*) from outbound_messages where client_id = $1 and channel_id = $2", [SAMPLE_BISTRO_DEMO_CLIENT_ID, SAMPLE_BISTRO_DEMO_EMAIL_ID]);
    expect(count.rows[0].count).toBe("1");
  });

  it("delivers a scheduled reminder and backup to a verified local staff mailbox", async () => {
    const destination = (await getPool().query<{ id: string }>(
      `insert into staff_notification_destinations
       (client_id,kind,destination,recipient_user_id,audience,verified_at,enabled,verification_evidence)
       values ($1,'email','responder@sample-bistro-demo.test',$2,'business',now(),true,'Synthetic Mailpit identity')
       returning id`, [SAMPLE_BISTRO_DEMO_CLIENT_ID, "00000000-0000-4000-8000-00000000a301"])).rows[0];
    await saveEscalationPolicy({ actor: { userId: "00000000-0000-4000-8000-00000000a303",
      clientId: SAMPLE_BISTRO_DEMO_CLIENT_ID, role: "client", email: "policy@sample-bistro-demo.test", name: "Demo policy manager" },
      clientId: SAMPLE_BISTRO_DEMO_CLIENT_ID, expectedVersion: 0,
      policy: { targetMinutes: 20, timezone: "Asia/Singapore", staffedHours: {},
        initialDestinationId: destination.id, reminderMinutes: [10], backupDestinationId: destination.id,
        outOfHoursAcknowledgement: null } });
    const raw = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <reminder-${randomUUID()}@example.test>\r\nSubject: Help\r\n` +
      `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="x"\r\n\r\n` +
      `--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="private.bin"\r\n\r\nabc\r\n--x--\r\n`);
    await sendRaw(raw);
    const job = (await getPool().query<{ id: string }>(
      "select id from inbound_jobs where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0];
    expect(await processInboundJob({ jobId: job.id })).toMatchObject({ outcome: "escalated" });
    const escalation = (await getPool().query<{ id: string }>(
      "select id from escalations where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0];
    await flushStaffNotifications(1, SAMPLE_BISTRO_DEMO_CLIENT_ID);
    await getPool().query(`update staff_notification_jobs set available_at = now() - interval '1 second'
      where escalation_id = $1 and kind <> 'initial'`, [escalation.id]);
    vi.stubEnv("PRONTO_LOCAL_SMTP_PORT", "11025");
    expect(await flushStaffNotifications(1, SAMPLE_BISTRO_DEMO_CLIENT_ID)).toMatchObject({ attempted: 1, failed: 1 });
    vi.stubEnv("PRONTO_LOCAL_SMTP_PORT", "1025");
    await getPool().query(`update staff_notification_jobs set available_at = now() - interval '1 second'
      where escalation_id = $1 and kind <> 'initial' and status = 'failed'`, [escalation.id]);
    expect(await flushStaffNotifications(10, SAMPLE_BISTRO_DEMO_CLIENT_ID)).toMatchObject({ attempted: 2, sent: 2 });
    const captured = (await mailpitMessages()).filter((message) => message.To.some((to) =>
      to.Address === "responder@sample-bistro-demo.test"));
    expect(captured.some((message) => message.Subject === "Re: Pronto reminder")).toBe(true);
    expect(captured.some((message) => message.Subject === "Re: Pronto backup escalation")).toBe(true);
    expect((await getPool().query("select count(*)::int as n from staff_notification_jobs where escalation_id = $1 and kind <> 'initial' and status = 'sent'", [escalation.id])).rows[0].n).toBe(2);
    expect((await getPool().query("select count(*)::int as n from staff_notification_jobs where escalation_id = $1 and kind <> 'initial' and provider_message_id is not null and transport_kind = 'email'", [escalation.id])).rows[0].n).toBe(2);
    expect((await flushStaffNotifications(10, SAMPLE_BISTRO_DEMO_CLIENT_ID)).attempted).toBe(0);
  });

  it("uses the configured out-of-hours customer acknowledgement without changing human ownership", async () => {
    const tomorrowUtc = String((new Date().getUTCDay() + 1) % 7);
    await saveEscalationPolicy({ actor: { userId: "00000000-0000-4000-8000-00000000a303",
      clientId: SAMPLE_BISTRO_DEMO_CLIENT_ID, role: "client", email: "policy@sample-bistro-demo.test", name: "Demo policy manager" },
      clientId: SAMPLE_BISTRO_DEMO_CLIENT_ID, expectedVersion: 0,
      policy: { targetMinutes: null, timezone: "UTC", staffedHours: { [tomorrowUtc]: { start: "09:00", end: "17:00" } },
        initialDestinationId: null, reminderMinutes: [], backupDestinationId: null,
        outOfHoursAcknowledgement: "Our team will review your enquiry during staffed hours." } });
    const raw = Buffer.from(`From: customer@example.test\r\nTo: ${SAMPLE_BISTRO_DEMO_SUPPORT_ADDRESS}\r\n` +
      `Message-ID: <outside-${randomUUID()}@example.test>\r\nSubject: Help\r\n` +
      `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="x"\r\n\r\n` +
      `--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="private.bin"\r\n\r\nabc\r\n--x--\r\n`);
    await sendRaw(raw);
    const job = (await getPool().query<{ id: string }>("select id from inbound_jobs where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0];
    expect(await processInboundJob({ jobId: job.id })).toMatchObject({ outcome: "escalated" });
    expect((await getPool().query("select body from outbound_messages where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0].body)
      .toBe("Our team will review your enquiry during staffed hours.");
    expect((await getPool().query("select status from conversations where client_id = $1", [SAMPLE_BISTRO_DEMO_CLIENT_ID])).rows[0].status)
      .toBe("escalated");
  });
});
