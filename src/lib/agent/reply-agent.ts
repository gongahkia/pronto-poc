import { logInfo, logWarn } from "@/lib/logger";
import { callModel } from "@/lib/harness/model";
import { classifyFailure } from "@/lib/harness/run";
import { assertFreeTierModel, groundedAnswerDecision, groundedAnswerRequest } from "@/lib/llm/free-providers";
import type { GenerateAnswerInput, GroundedAnswerDecision } from "@/lib/llm/types";

// The customer reply agent on the shared harness, behind
// PRONTO_HARNESS_REPLIES=1 (default off). It replaces only the model step of a
// grounded answer: the same packed prompt, schema and wire format as the Groq
// adapter, metered through the same turn budget and pilot allowance, with the
// same provider cooldowns. Mandatory post-steps are unchanged and not
// optional: the citation gate below, then the engine's grounding, citation,
// factual-value, handover and guardrail checks, which run on whatever this
// returns exactly as they do for the adapter.

export const REPLY_AGENT = { name: "reply", purpose: "customer_reply", promptVersion: "grounded-answer" } as const;

export { harnessRepliesEnabled } from "@/lib/harness/flags";

export async function harnessGroundedAnswer(provider: "groq" | "gemini", input: GenerateAnswerInput & { clientId: string },
  options: { stage: string; inputTokenEstimate: number; reservedOutputTokens: number }): Promise<GroundedAnswerDecision> {
  assertFreeTierModel(provider, input.responseModel);
  const request = groundedAnswerRequest(input);
  const started = Date.now();
  try {
    const response = await callModel({
      clientId: input.clientId, purpose: REPLY_AGENT.purpose, stage: options.stage, promptVersion: REPLY_AGENT.promptVersion,
      messages: [{ role: "system", content: request.system }, { role: "user", content: request.user }],
      schema: { name: request.schemaName, schema: request.schema },
      structuredTransport: "chat",
      maxOutputTokens: options.reservedOutputTokens,
      inputTokenEstimate: options.inputTokenEstimate,
      timeoutMs: input.timeoutMs ?? 25_000,
      signal: input.signal,
    }, { profile: { provider, model: input.responseModel } }, {
      // The engine records reply usage with its conversation and message.
      recordUsage: false,
      recovery: true,
      // Mandatory citation gate, inside the metered call like the adapter's.
      accept: raw => groundedAnswerDecision(provider, input, raw.content ?? "", { id: raw.responseId, model: raw.model,
        ...(raw.usage ? { usage: raw.usage } : {}) }),
    });
    const decision = response.value as GroundedAnswerDecision;
    logInfo("harness.run", { agent: REPLY_AGENT.name, stage: options.stage, clientId: input.clientId, conversationId: input.conversationId,
      requestId: input.requestId, status: "ok", steps: 1, action: decision.action, ms: Date.now() - started });
    return decision;
  } catch (error) {
    logWarn("harness.run", { agent: REPLY_AGENT.name, stage: options.stage, clientId: input.clientId, conversationId: input.conversationId,
      requestId: input.requestId, status: classifyFailure(error), steps: 1, ms: Date.now() - started, error });
    // Rethrow unchanged: the worker's retry and handover policy classifies it.
    throw error;
  }
}
