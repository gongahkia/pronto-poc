// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
import { getGenerationProvider } from "@/lib/llm";
import { withAiExecutionProfile } from "@/lib/llm/execution-mode";
import { withAgentTurn, turnBudgetSnapshot } from "@/lib/agent/turn-budget";
import type { GenerateAnswerInput } from "@/lib/llm/types";

// Customer replies on Groq go through the harness reply agent. These pin the
// request it sends and the decision or classified failure for each provider
// outcome (the same results the retired Groq adapter produced).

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

async function answer(body: unknown, input: Partial<GenerateAnswerInput> = {}) {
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

describe("customer replies on the harness", () => {
  it("sends the grounded-answer request once and returns the cited decision", async () => {
    const { result, sent, calls } = await answer(completion(JSON.stringify(decision)));
    expect(calls).toBe(1);
    expect(sent).toMatchObject({ model: "openai/gpt-oss-20b", reasoning_effort: "low", max_completion_tokens: 256,
      response_format: { type: "json_schema", json_schema: { name: "pronto_agent_decision", strict: true } } });
    expect(sent.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
    expect(result).toMatchObject({ ...decision, providerResponseId: "synthetic-response-id", actualModel: "openai/gpt-oss-20b",
      usage: { inputTokens: 120, outputTokens: 40 }, contextChunkIds: ["source-chunk"] });
  });

  it("demotes an uncited answer to an ungrounded handover", async () => {
    const { result } = await answer(completion(JSON.stringify({ ...decision, citedChunkIds: [] })));
    expect(result).toMatchObject({ action: "escalate", answer: null, reasonCode: "ungrounded_answer" });
  });

  it.each([
    ["malformed JSON", completion("not json"), "malformed_response"],
    ["a truncated answer", { ...completion(JSON.stringify(decision)), choices: [{ finish_reason: "length", message: { content: "{" } }] }, "output_truncated"],
    ["a different model", completion(JSON.stringify(decision), { model: "unexpected-paid-model" }), "invalid_response"],
    ["a refusal", { ...completion(null), choices: [{ finish_reason: "stop", message: { content: null, refusal: "No" } }] }, "invalid_response"],
  ])("classifies %s as a provider failure", async (_name, body, code) => {
    const { result } = await answer(body);
    expect(result).toMatchObject({ error: { name: "ProviderRequestError", code } });
  });

  it("checks the escalation-only schema for handoff intake and joins the customer turn's budget", async () => {
    const intake = await answer(completion(JSON.stringify({ ...decision, action: "escalate", answer: null })), { handoffReason: "refund" });
    expect(intake.sent.response_format.json_schema.schema.properties.action).toEqual({ type: "string", enum: ["escalate"] });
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
