// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn(), structured: vi.fn(), data: vi.fn(), pilot: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
vi.mock("@/lib/analytics/data", () => ({ getAnalyticsData: mocks.data }));
vi.mock("@/lib/private-pilot", async (original) => ({
  ...(await original<typeof import("@/lib/private-pilot")>()), pilotExecutionProfile: mocks.pilot,
}));
vi.mock("@/lib/llm/structured-insights", async (original) => ({
  ...(await original<typeof import("@/lib/llm/structured-insights")>()), generateStructuredInsights: mocks.structured,
}));
import { generateClientSynthesis } from "@/lib/analytics/synthesis";

const clientId = "6f1d8a52-6f0b-4c43-9a8e-3d1f0d6b7c11";
const c1 = "00000000-0000-4000-8000-000000001111", m1 = "00000000-0000-4000-8000-000000003333";
const sample = [{ id: c1, customer: "A", channel: "instagram", status: "active", needsTeam: false, assistantCompleted: true,
  updatedAt: "2026-12-01", messages: [{ id: m1, role: "customer", body: "When are you open?" }] }];
const synthesis = { summary: "One hours enquiry.", topics: [{ id: "hours", name: "Hours", description: "Hours", conversationIds: [c1] }],
  conversations: [{ id: c1, topicId: "hours", sentiment: "neutral", summary: "Asked for hours.", evidenceMessageIds: [m1] }],
  recommendations: [], knowledgeGaps: [] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.data.mockResolvedValue({ sample, days: 7, from: "a", until: "b", totals: {}, fingerprint: "fp", snapshot: null });
  mocks.pilot.mockResolvedValue({ provider: "groq", model: "openai/gpt-oss-20b" });
  mocks.query.mockImplementation(async (sql: string) =>
    /insert into client_insight_snapshots/.test(sql) ? { rows: [{ id: "snap-1" }], rowCount: 1 } : { rows: [], rowCount: 0 });
});

describe("analytics synthesis on the harness", () => {
  it("runs one metered harness call and records its usage once, tagged with the snapshot", async () => {
    mocks.structured.mockResolvedValue({ value: synthesis, responseId: "r1", actualModel: "openai/gpt-oss-20b",
      usage: { inputTokens: 900, outputTokens: 200 } });
    expect(await generateClientSynthesis(clientId, "user-1", "7")).toBe("snap-1");
    expect(mocks.structured).toHaveBeenCalledTimes(1);
    expect(mocks.structured.mock.calls[0][0]).toMatchObject({ clientId, provider: "groq", model: "openai/gpt-oss-20b" });
    const usage = mocks.query.mock.calls.filter(([sql]) => /insert into agent_usage_events/.test(sql));
    expect(usage).toHaveLength(1);
    expect(JSON.stringify(usage[0][1])).toContain("analytics_synthesis");
    expect(JSON.stringify(usage[0][1])).toContain("snap-1");
    expect(mocks.query.mock.calls.some(([sql]) => /status='ready'/.test(sql))).toBe(true);
  });

  it("marks the snapshot failed when the model's answer is invalid", async () => {
    mocks.structured.mockResolvedValue({ value: { summary: "x" }, responseId: "r1", actualModel: "openai/gpt-oss-20b" });
    await expect(generateClientSynthesis(clientId, "user-1", "7")).rejects.toThrow();
    expect(mocks.query.mock.calls.some(([sql]) => /status='failed',error_message='The model could not/.test(sql))).toBe(true);
  });
});
