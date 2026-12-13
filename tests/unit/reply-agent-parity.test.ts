// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
import { getGenerationProvider } from "@/lib/llm";
import { withAiExecutionProfile } from "@/lib/llm/execution-mode";
import { withAgentTurn, turnBudgetSnapshot } from "@/lib/agent/turn-budget";
import type { GenerateAnswerInput } from "@/lib/llm/types";

// The same grounded-answer input through the Groq adapter (flag off) and the
// harness reply agent (PRONTO_HARNESS_REPLIES=1) must send the same request
// and come back with the same decision or the same classified failure.

const clientId = "00000000-0000-4000-8000-00000000a101";
const chunk = { id: "source-chunk", client_id: clientId, source_id: "s", chunk_index: 0, content: "We close at 10pm.",
  token_estimate: 5, metadata: { sourceTitle: "Hours" } };
const base = { clientId, clientName: "Synthetic cafe", brandVoice: "Clear", promptPreamble: "Public demonstration",
  customerMessage: "When do you close?", recentMessages: [], retrievedChunks: [chunk], responseModel: "openai/gpt-oss-20b",
  maxOutputTokens: 256, timeoutMs: 5000 } as unknown as GenerateAnswerInput;
const decision = { action: "answer", answer: "We close at 10pm.", confidence: 0.9, reasonCode: "grounded_answer",
  reasonDetail: "Hours source", citedChunkIds: ["source-chunk"] };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const completion = (content: string | null, extra: Record<string, unknown> = {}) => ({ id: "synthetic-response-id",
  model: "openai/gpt-oss-20b", choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 40 }, ...extra });

async function answer(flag: "0" | "1", body: unknown, input: Partial<GenerateAnswerInput> = {}) {
  vi.stubEnv("PRONTO_HARNESS_REPLIES", flag);
  const fetch = vi.fn(async () => response(body));
  vi.stubGlobal("fetch", fetch);
  const result = await withAiExecutionProfile({ mode: "real", syntheticDemo: true },
    () => getGenerationProvider("groq").generateGroundedAnswer({ ...base, ...input })).catch((error: unknown) => ({ error }));
  const [resource, options] = fetch.mock.calls[0] as unknown as [Request | string, RequestInit];
  const sent = resource instanceof Request ? await resource.json() : JSON.parse(String(options.body));
  return { result, sent, calls: fetch.mock.calls.length };
}

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "synthetic-provider-key-never-used-live");
  for (const name of ["PRONTO_DEMO_REAL_AI_APPROVED", "PRONTO_GROQ_FREE_TIER_CONFIRMED", "PRONTO_CUSTOMER_DEMO_ENABLED"]) vi.stubEnv(name, "1");
  vi.stubEnv("PRONTO_USE_MOCK_AI", "0");
  mocks.query.mockReset();
  mocks.query.mockResolvedValue({ rows: [] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("customer replies on the harness (PRONTO_HARNESS_REPLIES)", () => {
  it.each([
    ["a grounded answer", completion(JSON.stringify(decision))],
    ["an uncited answer (demoted by the citation gate)", completion(JSON.stringify({ ...decision, citedChunkIds: [] }))],
    ["malformed JSON", completion("not json")],
    ["a truncated answer", { ...completion(JSON.stringify(decision)), choices: [{ finish_reason: "length", message: { content: "{" } }] }],
    ["a different model", completion(JSON.stringify(decision), { model: "unexpected-paid-model" })],
    ["a refusal", { ...completion(null), choices: [{ finish_reason: "stop", message: { content: null, refusal: "No" } }] }],
  ])("sends the same request and returns the same outcome for %s", async (_name, body) => {
    const off = await answer("0", body);
    const on = await answer("1", body);
    expect(on.sent).toEqual(off.sent);
    expect(on.calls).toBe(1);
    if ("error" in off.result) {
      expect(on.result).toMatchObject({ error: { name: (off.result.error as Error).name, code: (off.result.error as { code: string }).code } });
    } else {
      expect(on.result).toEqual(off.result);
    }
  });

  it("checks the escalation-only schema for handoff intake and joins the customer turn's budget", async () => {
    const off = await answer("0", completion(JSON.stringify({ ...decision, action: "escalate", answer: null })), { handoffReason: "refund" });
    const on = await answer("1", completion(JSON.stringify({ ...decision, action: "escalate", answer: null })), { handoffReason: "refund" });
    expect(on.sent.response_format).toEqual(off.sent.response_format);
    vi.stubEnv("PRONTO_HARNESS_REPLIES", "1");
    vi.stubGlobal("fetch", vi.fn(async () => response(completion(JSON.stringify(decision)))));
    const snapshots = await withAiExecutionProfile({ mode: "real", syntheticDemo: true }, () =>
      withAgentTurn(async () => {
        await getGenerationProvider("groq").generateGroundedAnswer(base);
        const after = turnBudgetSnapshot();
        const second = await getGenerationProvider("groq").generateGroundedAnswer(base).catch((error: Error) => error);
        return { after, second };
      }, { clientId, maxCalls: 1, purpose: "customer_reply" }));
    expect(snapshots.after).toMatchObject({ calls: 1, steps: [{ stage: "answer", actualTokens: 160 }] });
    expect(snapshots.second).toMatchObject({ name: "TurnBudgetExceededError", reason: "calls" });
    // Provider cooldowns are consulted per tenant, as on the adapter path.
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("provider_cooldowns"))).toBe(true);
  });
});
