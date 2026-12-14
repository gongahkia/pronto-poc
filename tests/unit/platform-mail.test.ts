import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
vi.mock("@/lib/env", () => ({ appBaseUrl: () => "https://pronto.example.test" }));

import {
  deliverPlatformAlert,
  parseAlertRecipients,
  platformMailConfig,
} from "@/lib/platform-mail";
import { DASHBOARD_ONLY_DETAIL, handoverAlertText, ownerEmailAlertsEnabled, sendOwnerHandoverEmails } from "@/lib/self-serve/alerts";
import { alertSettings } from "@/lib/alert-checks";

const alert = {
  dedupeKey: "owner_handover:esc-1:user-1",
  kind: "owner_handover" as const,
  clientId: "client-1",
  escalationId: "esc-1",
  recipient: "Owner@Fixture.Example",
  subject: "Pronto handover: a customer needs you",
  text: "Pronto needs your help.",
};

function sql(callIndex: number) {
  return String(mocks.query.mock.calls[callIndex]?.[0] ?? "");
}

describe("platform alert mailer", () => {
  beforeEach(() => {
    mocks.query.mockReset();
    vi.stubEnv("PRONTO_ALERT_RESEND_API_KEY", "re_test_not_live");
    vi.stubEnv("PRONTO_ALERT_FROM_ADDRESS", "Pronto Alerts <alerts@pronto.example.test>");
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    vi.stubEnv("PRONTO_DEMO_ONLY_DELIVERY", "0");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("records a skipped delivery with a clear reason when Resend is not configured", async () => {
    vi.stubEnv("PRONTO_ALERT_RESEND_API_KEY", "");
    mocks.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ status: "skipped" }] });
    const fetchFn = vi.fn();
    const result = await deliverPlatformAlert({ ...alert, fetchFn });
    expect(result).toMatchObject({ status: "skipped", detail: expect.stringContaining("PRONTO_ALERT_RESEND_API_KEY") });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(sql(0)).toContain("'skipped'");
  });

  it("rejects unsafe sender configuration and disables sends in the protected demo", () => {
    vi.stubEnv("PRONTO_ALERT_FROM_ADDRESS", "alerts@pronto.example.test\r\nBcc: x@y.z");
    expect(platformMailConfig()).toHaveProperty("unavailable");
    vi.stubEnv("PRONTO_ALERT_FROM_ADDRESS", "alerts@pronto.example.test");
    expect(platformMailConfig()).toEqual({ apiKey: "re_test_not_live", from: "alerts@pronto.example.test" });
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "protected-demo");
    expect(platformMailConfig()).toHaveProperty("unavailable");
  });

  it("claims the step, sends through Resend with an idempotency key and marks it sent", async () => {
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "delivery-1", attempt_count: 1 }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: "resend-123" }), { status: 200 }));
    const result = await deliverPlatformAlert({ ...alert, fetchFn: fetchFn as unknown as typeof fetch });
    expect(result).toMatchObject({ status: "sent", providerMessageId: "resend-123" });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_not_live");
    expect(headers["Idempotency-Key"]).toBe("pronto-alert/delivery-1");
    expect(JSON.parse(String(init.body))).toMatchObject({
      from: "Pronto Alerts <alerts@pronto.example.test>",
      to: ["owner@fixture.example"],
      subject: alert.subject,
      text: alert.text,
    });
    expect(sql(0)).toContain("on conflict(dedupe_key)");
    expect(sql(1)).toContain("status='sent'");
    expect(mocks.query.mock.calls[1][1]).toEqual(["delivery-1", "resend-123"]);
  });

  it("does not send again when the step was already claimed or sent", async () => {
    mocks.query
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ status: "sent", error: null, attempt_count: 1 }] });
    const fetchFn = vi.fn();
    expect(await deliverPlatformAlert({ ...alert, fetchFn })).toMatchObject({ status: "sent", duplicate: true });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("marks a definite rejection failed and a 5xx or network error uncertain", async () => {
    for (const [response, expected] of [
      [new Response("bad", { status: 422 }), "failed"],
      [new Response("down", { status: 503 }), "uncertain"],
      [new Error("socket hang up"), "uncertain"],
    ] as const) {
      mocks.query.mockReset();
      mocks.query
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "delivery-2", attempt_count: 1 }] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      const fetchFn = vi.fn(async () => {
        if (response instanceof Error) throw response;
        return response;
      });
      const result = await deliverPlatformAlert({ ...alert, fetchFn: fetchFn as unknown as typeof fetch });
      expect(result.status).toBe(expected);
      expect(mocks.query.mock.calls[1][1]).toEqual(["delivery-2", expected, expect.any(String)]);
    }
  });

  it("parses operator recipients and ignores invalid entries", () => {
    expect(parseAlertRecipients(" Ops@Example.test, bad, ops@example.test,second@example.test ")).toEqual([
      "ops@example.test",
      "second@example.test",
    ]);
    expect(parseAlertRecipients(undefined)).toEqual([]);
  });
});

describe("owner handover alert content", () => {
  it("links the native Instagram inbox and the Pronto conversation without message text", () => {
    const { subject, text } = handoverAlertText({
      conversation_id: "conv-1",
      customer_handle: "jasmine.eats\nInjected",
      channel_kind: "instagram",
      channel_name: "Cafe IG",
    }, "owner_handover");
    expect(subject).not.toMatch(/[\r\n]/);
    expect(text).toContain("Pronto needs your help with jasmine.eats Injected on Cafe IG.");
    expect(text).toContain("https://www.instagram.com/direct/inbox/");
    expect(text).toContain("https://pronto.example.test/client/conversations/conv-1");
    const reminder = handoverAlertText({ conversation_id: "conv-1", customer_handle: "", channel_kind: "instagram",
      channel_name: "Cafe IG" }, "owner_reminder", 61);
    expect(reminder.text).toContain("Reminder: a customer on Cafe IG is still waiting for you (61 minutes so far).");
  });

  it("says why: quotes the owner's matched Do's and Don'ts line, never the model's reasoning", () => {
    const { text } = handoverAlertText({
      conversation_id: "conv-1", customer_handle: "jasmine.eats", channel_kind: "instagram", channel_name: "Cafe IG",
      reason_code: "selfserve_handover",
      reason_detail: "Do's and Don'ts line 3 (- Always hand over bookings over 8 people.): MODEL REASONING CANARY",
    }, "owner_handover");
    expect(text).toContain("Why: Matches your Do’s and Don’ts: “Always hand over bookings over 8 people.”");
    expect(text).not.toContain("CANARY");
    const other = handoverAlertText({ conversation_id: "conv-1", customer_handle: "x", channel_kind: "instagram",
      channel_name: "Cafe IG", reason_code: "human_handoff_requested", reason_detail: "raw detail" }, "owner_handover");
    expect(other.text).toContain("Why: Customer asked for a person");
    expect(other.text).not.toContain("raw detail");
  });

  it("sends no handover email or reminder while alerts are dashboard-only", async () => {
    vi.stubEnv("PRONTO_OWNER_EXTERNAL_ALERTS", "");
    try {
      const calls = mocks.query.mock.calls.length;
      expect(await sendOwnerHandoverEmails("client-1", "esc-1", "owner_reminder")).toMatchObject({ sent: 0, skipped: DASHBOARD_ONLY_DETAIL });
      expect(mocks.query.mock.calls.length).toBe(calls);
    } finally { vi.unstubAllEnvs(); }
  });

  it("defaults on for private-pilot workspaces and respects the owner's choice", () => {
    const alerts = { whatsapp_enabled: false, whatsapp_number: "", email_enabled: false, email_address: "" };
    expect(ownerEmailAlertsEnabled({ alerts }, true)).toBe(true);
    expect(ownerEmailAlertsEnabled({ alerts }, false)).toBe(false);
    expect(ownerEmailAlertsEnabled({ alerts: { ...alerts, owner_email_enabled: false } }, true)).toBe(false);
  });
});

describe("alert timing settings", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("uses documented defaults and rejects invalid overrides", () => {
    vi.stubEnv("PRONTO_HANDOVER_OWNER_REMINDER_MINUTES", "");
    vi.stubEnv("PRONTO_HANDOVER_OPERATOR_ALERT_MINUTES", "-5");
    vi.stubEnv("PRONTO_OPERATOR_ALERT_THROTTLE_MINUTES", "abc");
    vi.stubEnv("PRONTO_QUEUE_AGE_ALERT_MINUTES", "30");
    vi.stubEnv("PRONTO_OPERATOR_ALERT_EMAILS", "ops@example.test");
    expect(alertSettings()).toEqual({
      ownerReminderMinutes: 60,
      operatorAlertMinutes: 180,
      throttleMinutes: 60,
      queueAgeMinutes: 30,
      operatorRecipients: ["ops@example.test"],
    });
  });
});
