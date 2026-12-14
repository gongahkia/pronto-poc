import { privatePilotEnabled } from "@/lib/pilot-policy";
import { z } from "zod";
import {demoBusinessScope} from '@/lib/demo-business';
import { aiExecutionProfile } from "@/lib/llm/execution-mode";
import { envApiKeyForProvider } from "@/lib/llm/credentials";
import { LlmConfigurationError, normalizeProviderError, ProviderRequestError } from "@/lib/llm/errors";
import { buildGroundedAnswerInstructions, buildGroundedAnswerUserInput } from "@/lib/llm/prompt";
import { demoModelChoices, GEMINI_EMBEDDING_MODEL } from "@/lib/llm/demo-models";
import { logInfo } from "@/lib/logger";
import { instagramTestAiConfiguration, instagramTestModel } from "@/lib/channels/instagram-test-ai";
import { demoInstagramConfiguration } from "@/lib/channels/instagram-demo";
import { parseReservationExtraction, reservationExtractionJsonSchema } from "@/lib/llm/reservation-extraction";
import type { GenerateAnswerInput, GroundedAnswerDecision, LlmCallContext, LlmProvider, ReplyMetering } from "@/lib/llm/types";

const decisionSchema = z.object({ action: z.enum(["answer", "escalate"]), answer: z.string().nullable(),
  confidence: z.number().min(0).max(1), reasonCode: z.string().min(1), reasonDetail: z.string().min(1),
  citedChunkIds: z.array(z.string()) }).strict();
const jsonSchema = { type: "object", additionalProperties: false,
  properties: { action: { type: "string", enum: ["answer", "escalate"] }, answer: { type: ["string", "null"] },
    confidence: { type: "number" }, reasonCode: { type: "string" }, reasonDetail: { type: "string" },
    citedChunkIds: { type: "array", items: { type: "string" } } },
  required: ["action", "answer", "confidence", "reasonCode", "reasonDetail", "citedChunkIds"] };

export function freeProviderRequirements(provider: "gemini" | "groq"): string[] {
  const key = provider === "gemini" ? "GEMINI_API_KEY" : "GROQ_API_KEY";
  const tier = provider === "gemini" ? "PRONTO_GEMINI_FREE_TIER_CONFIRMED" : "PRONTO_GROQ_FREE_TIER_CONFIRMED";
  return [...(!envApiKeyForProvider(provider) ? [key] : []),
    ...(process.env.PRONTO_DEMO_REAL_AI_APPROVED !== "1" ? ["PRONTO_DEMO_REAL_AI_APPROVED=1"] : []),
    ...(process.env[tier] !== "1" ? [`${tier}=1 after checking the account's free tier`] : [])];
}
export function freeProviderApiKey(provider: "gemini" | "groq", clientId?: string): string {
  const profile = aiExecutionProfile();
  if (privatePilotEnabled() && provider === "groq" && clientId && profile?.privatePilotClientId === clientId &&
      profile.mode === "real" && profile.provider === "groq" && profile.model === "openai/gpt-oss-20b" &&
      profile.retrievalMode === "local_text" && process.env.PRONTO_PILOT_INFERENCE_APPROVED === "1") {
    const key = envApiKeyForProvider("groq");
    if (!key) throw new LlmConfigurationError("groq", "Configure the private pilot Groq credential.");
    return key;
  }
  const instagramDemo = provider === "groq" && clientId === demoBusinessScope().clientId &&
    profile?.instagramDemoClientId === clientId && Boolean(demoInstagramConfiguration()) &&
    profile.mode === "real" && profile.provider === "groq" && profile.model === instagramTestModel &&
    profile.retrievalMode === "local_text" && profile.embeddingProvider === "none" && profile.embeddingModel === "none";
  const instagramTest = provider === "groq" && Boolean(clientId) && profile?.instagramTestClientId === clientId &&
    instagramTestAiConfiguration()?.clientId === clientId && profile?.mode === "real" &&
    profile.provider === "groq" && profile.model === instagramTestModel && profile.retrievalMode === "local_text" &&
    profile.embeddingProvider === "none" && profile.embeddingModel === "none";
  const missing = freeProviderRequirements(provider).filter(item => !instagramTest || item !== "PRONTO_DEMO_REAL_AI_APPROVED=1");
  if (missing.length) throw new LlmConfigurationError(provider, missing.join(", "));
  if (!instagramTest && !instagramDemo && (!profile?.syntheticDemo || clientId !== demoBusinessScope().clientId))
    throw new LlmConfigurationError(provider, "Free-tier POC inference requires the selected synthetic demo business or the explicitly scoped Instagram test.");
  return envApiKeyForProvider(provider)!;
}

/** Only the verified free-tier models may answer customers. */
export function assertFreeTierModel(provider: "gemini" | "groq", model: string) {
  if (!demoModelChoices.some(choice => choice.provider === provider && choice.model === model))
    throw new LlmConfigurationError(provider, "The requested model is not in the verified POC allowlist.");
}
/** The grounded-answer request the free-tier chat providers send (shared with the harness reply agent). */
export function groundedAnswerRequest(input: GenerateAnswerInput) {
  return {
    system: buildGroundedAnswerInstructions(input),
    user: buildGroundedAnswerUserInput(input),
    maxOutputTokens: Math.min(4000, Math.max(64, input.maxOutputTokens ?? 800)),
    schemaName: input.reservationExtraction ? "pronto_reservation_query" : "pronto_agent_decision",
    schema: (input.reservationExtraction ? reservationExtractionJsonSchema : input.handoffReason
      ? { ...jsonSchema, properties: { ...jsonSchema.properties, action: { type: "string", enum: ["escalate"] } } } : jsonSchema) as Record<string, unknown>,
  };
}

/**
 * Turns the model's JSON content into a decision. An answer without citations
 * (outside conversational turns) becomes an ungrounded escalation here, before
 * the engine's grounding, citation and factual-value checks run.
 */
export function groundedAnswerDecision(provider: "gemini" | "groq", input: GenerateAnswerInput, content: string,
  response: { id: string; model: string; usage?: GroundedAnswerDecision["usage"] }): GroundedAnswerDecision {
  let decision: z.infer<typeof decisionSchema>;
  try { decision = input.reservationExtraction ? decisionSchema.parse(parseReservationExtraction(content)) : decisionSchema.parse(JSON.parse(content)); }
  catch { throw new ProviderRequestError(provider, "malformed_response"); }
  if (decision.action === "answer" && (!decision.answer || (!decision.citedChunkIds.length && !input.conversationalTurn)))
    decision = { ...decision, action: "escalate", answer: null, reasonCode: "ungrounded_answer",
      reasonDetail: "Provider returned an answer without source citations.", confidence: Math.min(decision.confidence, 0.4) };
  logInfo("llm.generation_completed", { clientId: input.clientId, conversationId: input.conversationId,
    requestId: input.requestId, provider, model: input.responseModel, action: decision.action,
    providerRequestId: response.id });
  return { ...decision, providerResponseId: response.id, actualModel: response.model,
    ...(response.usage ? { usage: response.usage } : {}) };
}

export class FreeTierProvider implements LlmProvider {
  constructor(private readonly provider: "gemini" | "groq") {}
  /** Customer replies run on the agent harness: the reply agent in src/lib/agent/reply-agent.ts. */
  async generateGroundedAnswer(input: GenerateAnswerInput, metering?: ReplyMetering): Promise<GroundedAnswerDecision> {
    if (!input.clientId) throw new LlmConfigurationError(this.provider, "A business is required for customer replies.");
    const { harnessGroundedAnswer } = await import("@/lib/agent/reply-agent");
    return harnessGroundedAnswer(this.provider, { ...input, clientId: input.clientId }, metering ?? {
      stage: "answer", reservedOutputTokens: input.maxOutputTokens ?? 800 });
  }

  async embed(texts: string[], model: string, context: LlmCallContext = {}): Promise<number[][]> {
    if (this.provider !== "gemini" || model !== GEMINI_EMBEDDING_MODEL)
      throw new LlmConfigurationError(this.provider, "Use Gemini gemini-embedding-2 for this POC's embeddings.");
    const key = freeProviderApiKey("gemini", context.clientId);
    if (!texts.length || texts.length > 32 || texts.some(text => !text.trim() || text.length > 16000))
      throw new LlmConfigurationError("gemini", "Embedding input exceeds the bounded synthetic batch.");
    const vectors: number[][] = [];
    // Embedding 2 aggregates multiple parts: send one document per request. No paid Batch API.
    for (const text of texts) {
      try {
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent", {
          method: "POST", redirect: "error", signal: context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(context.timeoutMs ?? 25000)]) : AbortSignal.timeout(context.timeoutMs ?? 25000),
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ content: { parts: [{ text: context.embeddingTask === "query"
            ? `task: question answering | query: ${text}` : `title: none | text: ${text}` }] }, output_dimensionality: 1536 }),
        });
        if (!response.ok) throw normalizeProviderError("gemini", { status: response.status, headers: response.headers });
        const data = await response.json() as { embedding?: { values?: unknown } };
        const vector = data.embedding?.values;
        if (!Array.isArray(vector) || vector.length !== 1536 || vector.some(n => typeof n !== "number" || !Number.isFinite(n)) ||
            !vector.some(n => n !== 0)) throw new ProviderRequestError("gemini", "invalid_response");
        vectors.push(vector);
      } catch (error) { throw normalizeProviderError("gemini", error); }
    }
    logInfo("llm.embedding.completed", { provider: "gemini", model, inputCount: texts.length,
      embeddingCount: vectors.length, clientId: context.clientId, conversationId: context.conversationId });
    return vectors;
  }
}
