import { z } from "zod";
import { query } from "@/lib/db";
import { pilotExecutionProfile } from "@/lib/private-pilot";
import { demoBusinessScope } from "@/lib/demo-business";
import { profileForDemoChoice } from "@/lib/customer-demo-ai";
import { assertCustomerDemoEnabled } from "@/lib/customer-demo-boundary";
import { withAiExecutionProfile, type AiExecutionProfile } from "@/lib/llm/execution-mode";
import { generateStructuredInsights, openAiCompatibleClient } from "@/lib/llm/structured-insights";
import { normalizeProviderError, ProviderRequestError } from "@/lib/llm/errors";
import { selectModel } from "@/lib/llm/catalog";
import { recordAgentUsageEvent, estimateGenerationCost, estimateGenerationCostFromTokens } from "@/lib/costing";
import { runTurnModelCall } from "@/lib/agent/turn-budget";
import { withProviderRecovery } from "@/lib/llm/recovery";
import { assertAccountCapacity } from "@/lib/llm/account-limits";
import { estimateTokens } from "@/lib/knowledge/chunk";
import type { ModelMessage, ModelRequest, ModelResponse, ToolCallRequest } from "./types";

// The harness's single door to a model. It picks the workspace's provider
// (private pilot, synthetic demo or configured), meters the call through the
// shared turn budget and private pilot allowance, records usage, and checks
// the provider answered with the model we asked for.

type Profile = { provider: string; model: string; execution: AiExecutionProfile };
/** Per-run cache so a multi-step run resolves the workspace's model once. */
export type ModelSession = { profile?: { provider: string; model: string; execution?: AiExecutionProfile } };
export type CallOptions = {
  /** Record an agent_usage_events row (default). Customer replies are recorded by their caller, with message links. */
  recordUsage?: boolean;
  /** Apply per-tenant provider cooldowns and record new ones, as customer replies always have. */
  recovery?: boolean;
  /** Validates the raw response inside the metered call, so its failures count like provider failures. */
  accept?: (response: ModelResponse) => unknown;
  /** Extra metadata for the usage record (for example the analytics snapshot id). */
  usageMetadata?: Record<string, unknown>;
};

/** Providers with OpenAI-compatible native tool calling in Pronto. Others use the structured fallback. */
export const nativeToolProviders = new Set(["groq", "gemini", "openai", "azure"]);

export async function resolveModelProfile(clientId: string): Promise<Profile> {
  const demo = clientId === demoBusinessScope().clientId;
  if (demo) await assertCustomerDemoEnabled();
  const configured = (
    await query<{ response_provider: string; response_model: string }>(
      "select response_provider,response_model from agent_configs where client_id=$1",
      [clientId],
    )
  ).rows[0];
  if (!configured) throw new Error("Configure a response model before processing business sources.");
  const pilot = await pilotExecutionProfile(clientId);
  const profile = pilot ?? (demo
    ? profileForDemoChoice("groq-oss")
    : { provider: configured.response_provider, model: configured.response_model });
  if (!profile?.provider || !profile.model) throw new Error("Choose a supported response model.");
  return { provider: profile.provider, model: profile.model,
    execution: { ...pilot, mode: "real", provider: profile.provider, model: profile.model, syntheticDemo: demo } };
}

const requestText = (request: ModelRequest) =>
  JSON.stringify(request.messages.map(message => "images" in message ? { ...message, images: undefined } : message)) + (request.tools ? JSON.stringify(request.tools) : "") +
  (request.schema ? JSON.stringify(request.schema.schema) : "");

/**
 * One metered model call. Must run inside withAgentTurn (runAgent and
 * runStructured open one) so the call, token and deadline budgets and the
 * private pilot allowance apply.
 */
export async function callModel(request: ModelRequest, session: ModelSession = {}, options: CallOptions = {}): Promise<ModelResponse> {
  const selected = session.profile ??= await resolveModelProfile(request.clientId);
  const { provider, model } = selected;
  const call = async () => {
    // Before the business's own allowance is reserved: a refused call costs it nothing.
    await assertAccountCapacity(provider, model, request.clientId);
    const response = await runTurnModelCall(request.stage, request.inputTokenEstimate ?? estimateTokens(requestText(request)),
      request.maxOutputTokens, control => {
        const perform = async () => {
          const raw = await transport({ ...request, signal: control.signal ?? request.signal,
            timeoutMs: Math.min(request.timeoutMs ?? 45000, control.timeoutMs ?? Infinity) }, provider, model);
          return options.accept ? { ...raw, value: await options.accept(raw) } : raw;
        };
        return options.recovery ? withProviderRecovery(provider, perform) : perform();
      });
    if (options.recordUsage !== false) {
      const costLabel = selectModel({ provider, task: "agent_answer" }).costLabel;
      await recordAgentUsageEvent({
        clientId: request.clientId,
        provider,
        model: response.model,
        operation: "generation",
        estimate: response.usage
          ? estimateGenerationCostFromTokens({ ...response.usage, costLabel })
          : estimateGenerationCost({ inputText: requestText(request),
            outputText: JSON.stringify(response.value ?? { content: response.content, toolCalls: response.toolCalls }), costLabel }),
        metadata: {
          purpose: request.purpose,
          promptVersion: request.promptVersion,
          providerResponseId: response.responseId,
          usageSource: response.usage ? "provider" : "estimate",
          transport: response.transport,
          ...options.usageMetadata,
        },
      });
    }
    if (response.model !== model) throw new Error("The provider returned an unexpected model.");
    return response;
  };
  return selected.execution ? withAiExecutionProfile(selected.execution, call) : call();
}

function transport(request: ModelRequest, provider: string, model: string): Promise<ModelResponse> {
  if (request.messages.some(message => "images" in message && message.images?.length)) return chatWithImages(request, provider, model);
  if (request.tools?.length && nativeToolProviders.has(provider)) return chatWithTools(request, provider, model);
  if (!request.tools?.length && request.structuredTransport === "chat") return chatJson(request, provider, model);
  if (request.tools?.length) return structuredToolFallback(request, provider, model);
  return structuredOutput(request, provider, model);
}

const usageOf = (usage: { prompt_tokens: number; completion_tokens: number;
  completion_tokens_details?: { reasoning_tokens?: number } } | undefined) => usage ? { usage: {
  inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens,
  ...(usage.completion_tokens_details?.reasoning_tokens !== undefined
    ? { reasoningTokens: usage.completion_tokens_details.reasoning_tokens } : {}) } } : {};

/** Groq (and other OpenAI-compatible chat APIs) with native `tools` / `tool_calls`. */
async function chatWithTools(request: ModelRequest, provider: string, model: string): Promise<ModelResponse> {
  const client = openAiCompatibleClient(provider, model, request.clientId, request.timeoutMs ?? 45000);
  try {
    const limit = Math.min(4000, Math.max(64, request.maxOutputTokens));
    const response = await client.chat.completions.create({
      model,
      messages: request.messages.map(toChatMessage),
      tools: request.tools!.map(tool => ({ type: "function" as const,
        function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
      tool_choice: request.toolChoice ?? "auto",
      ...(provider === "gemini" ? { max_tokens: limit } : { max_completion_tokens: limit }),
      ...(provider === "groq" || provider === "gemini" ? { reasoning_effort: "low" as const } : {}),
    }, { signal: request.signal });
    const choice = response.choices[0];
    if (choice?.finish_reason === "length") throw new ProviderRequestError(provider, "output_truncated");
    if (!choice || choice.message.refusal) throw new ProviderRequestError(provider, "invalid_response");
    const toolCalls: ToolCallRequest[] = (choice.message.tool_calls ?? []).flatMap(call =>
      call.type === "function" ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments ?? "" }] : []);
    const content = choice.message.content ?? null;
    if (!toolCalls.length && !content?.trim()) throw new ProviderRequestError(provider, "malformed_response");
    return { content, toolCalls, responseId: response.id, model: response.model.replace(/^models\//, ""),
      transport: "tools", ...usageOf(response.usage) };
  } catch (error) { throw normalizeProviderError(provider, error); }
}

/**
 * A schema-constrained chat completion with the customer reply's checks: the
 * provider must answer with the requested model and finish normally.
 */
async function chatJson(request: ModelRequest, provider: string, model: string): Promise<ModelResponse> {
  if (!request.schema) throw new Error("A structured model call needs a schema.");
  const timeoutMs = request.timeoutMs ?? 25000;
  const client = openAiCompatibleClient(provider, model, request.clientId, timeoutMs);
  try {
    const limit = Math.min(4000, Math.max(64, request.maxOutputTokens));
    const response = await client.chat.completions.create({
      model,
      messages: request.messages.map(toChatMessage),
      ...(provider === "gemini" ? { max_tokens: limit } : { max_completion_tokens: limit }),
      reasoning_effort: "low",
      response_format: { type: "json_schema", json_schema: { name: request.schema.name, strict: true, schema: request.schema.schema } },
    }, { signal: request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    if (typeof response.model !== "string" || response.model.replace(/^models\//, "") !== model)
      throw new ProviderRequestError(provider, "invalid_response");
    const choice = response.choices[0];
    if (choice?.finish_reason === "length") throw new ProviderRequestError(provider, "output_truncated");
    if (!choice || choice.finish_reason !== "stop" || choice.message.refusal) throw new ProviderRequestError(provider, "invalid_response");
    if (!choice.message.content) throw new ProviderRequestError(provider, "malformed_response");
    return { content: choice.message.content, toolCalls: [], responseId: response.id, model: response.model.replace(/^models\//, ""),
      transport: "structured", ...usageOf(response.usage) };
  } catch (error) { throw normalizeProviderError(provider, error); }
}

/** Pictures plus text, answered as JSON. The caller validates the shape: this model has no strict schema mode. */
async function chatWithImages(request: ModelRequest, provider: string, model: string): Promise<ModelResponse> {
  const client = openAiCompatibleClient(provider, model, request.clientId, request.timeoutMs ?? 25000);
  try {
    const response = await client.chat.completions.create({
      model,
      messages: request.messages.map(message => message.role === "user" && message.images?.length
        ? { role: "user" as const, content: [{ type: "text" as const, text: message.content },
          ...message.images.map(image => ({ type: "image_url" as const, image_url: { url: `data:image/jpeg;base64,${image}` } }))] }
        : toChatMessage(message)),
      max_completion_tokens: request.maxOutputTokens,
      reasoning_effort: "none",
      response_format: { type: "json_object" },
    }, { signal: request.signal });
    const choice = response.choices[0];
    if (choice?.finish_reason === "length") throw new ProviderRequestError(provider, "output_truncated");
    if (!choice?.message.content || choice.message.refusal) throw new ProviderRequestError(provider, "invalid_response");
    let value: unknown;
    try { value = JSON.parse(choice.message.content); } catch { throw new ProviderRequestError(provider, "malformed_response"); }
    return { content: null, toolCalls: [], value, responseId: response.id, model: response.model, transport: "structured", ...usageOf(response.usage) };
  } catch (error) { throw normalizeProviderError(provider, error); }
}

function toChatMessage(message: ModelMessage) {
  if (message.role === "assistant")
    return { role: "assistant" as const, content: message.content,
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls.map(call => ({ id: call.id, type: "function" as const,
        function: { name: call.name, arguments: call.arguments } })) } : {}) };
  if (message.role === "tool") return { role: "tool" as const, tool_call_id: message.tool_call_id, content: message.content };
  return { role: message.role, content: message.content };
}

/** A schema-constrained answer through the existing structured adapters (all providers). */
async function structuredOutput(request: ModelRequest, provider: string, model: string): Promise<ModelResponse> {
  if (!request.schema) throw new Error("A structured model call needs a schema or tools.");
  const system = request.messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
  const rest = request.messages.filter(m => m.role !== "system");
  const data = rest.length === 1 && rest[0].role === "user" ? rest[0].content : JSON.stringify(rest);
  const result = await generateStructuredInsights({ signal: request.signal, clientId: request.clientId, provider, model,
    instructions: system, data, schema: request.schema.schema });
  return { content: null, toolCalls: [], value: result.value, responseId: result.responseId, model: result.actualModel,
    transport: "structured", ...(result.usage ? { usage: result.usage } : {}) };
}

/**
 * Tool calling for providers without native tools: the model picks at most one
 * tool through a flat schema (nested tool objects were rejected by strict JSON
 * modes), with arguments as a JSON string the harness validates like any call.
 */
async function structuredToolFallback(request: ModelRequest, provider: string, model: string): Promise<ModelResponse> {
  const names = request.toolChoice === "none" ? [] : request.tools!.map(tool => tool.name);
  const shape = z.object({ content: z.string(), tool: z.enum(["none", ...names] as [string, ...string[]]), tool_arguments: z.string() }).strict();
  const system = request.messages.filter(m => m.role === "system").map(m => m.content).join("\n\n") +
    `\n\nTools: ${JSON.stringify(names.length ? request.tools : [])}. To call one, set "tool" to its name and "tool_arguments" to a JSON object string of its parameters; then leave "content" "". Otherwise set "tool" to "none", "tool_arguments" to "{}", and put your reply in "content". Earlier tool results appear as role "tool" messages.`;
  const response = await structuredOutput({ ...request, messages: [{ role: "system", content: system },
    { role: "user", content: JSON.stringify(request.messages.filter(m => m.role !== "system")) }],
  schema: { name: "pronto_agent_step", schema: z.toJSONSchema(shape) as Record<string, unknown> } }, provider, model);
  const parsed = shape.safeParse(response.value);
  if (!parsed.success) throw new ProviderRequestError(provider, "malformed_response");
  const { content, tool, tool_arguments } = parsed.data;
  return { ...response, value: undefined, content: content || null,
    toolCalls: tool === "none" ? [] : [{ id: `fallback-${response.responseId}`, name: tool, arguments: tool_arguments }] };
}
