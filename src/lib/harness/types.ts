import type { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import type { PilotModelPurpose } from "@/lib/private-pilot";
import type { LlmTokenUsage } from "@/lib/llm/types";

// The shared agent harness: an agent is instructions plus a tool set; the
// harness owns the loop, budgets, metering, tenant/permission checks,
// proposals, logging and failure classification.

/** Who the agent is acting for. Tools must scope every read and write to clientId. */
export type HarnessContext = {
  clientId: string;
  /** The signed-in person for owner-facing agents. Customer-facing agents have none. */
  user?: SessionUser;
  requestId?: string;
};

export type ToolCallRequest = { id: string; name: string; arguments: string };

export type ModelMessage =
  | { role: "system"; content: string }
  /** images: base64 JPEGs, for a model that reads pictures. Never logged or stored. */
  | { role: "user"; content: string; images?: string[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCallRequest[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export type ModelRequest = {
  clientId: string;
  /** Usage label, recorded as metadata.purpose (for example selfserve_assistant). */
  purpose: string;
  /** Turn-budget stage name shown in decision traces (for example triage, assistant). */
  stage: string;
  promptVersion: string;
  messages: ModelMessage[];
  /** Native tools. Omit for a structured-output call. */
  tools?: ToolSpec[];
  toolChoice?: "auto" | "none";
  /** Structured output (JSON schema). Used when there are no tools. */
  schema?: { name: string; schema: Record<string, unknown> };
  maxOutputTokens: number;
  /** Turn-budget token estimate for the input; defaults to an estimate of the serialized request. */
  inputTokenEstimate?: number;
  /**
   * How a schema call reaches the provider: the shared structured adapters
   * (default), or chat completions with response_format (the customer reply
   * wire format, with its finish-reason and model-identity checks).
   */
  structuredTransport?: "adapter" | "chat";
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type ModelResponse = {
  content: string | null;
  toolCalls: ToolCallRequest[];
  /** Parsed structured output, when a schema was requested. */
  value?: unknown;
  usage?: LlmTokenUsage;
  model: string;
  responseId: string;
  /** Which transport answered: native tools, or the structured-output fallback. */
  transport: "tools" | "structured";
};

/** Permission a tool needs, checked by the harness before it runs or is proposed. */
export type ToolPermission = (ctx: HarnessContext) => Promise<boolean>;

type ToolBase<A> = {
  name: string;
  description: string;
  parameters: z.ZodType<A>;
  permission: ToolPermission;
  /** Shown to the model when the permission check fails. */
  deniedMessage?: string;
};

/** A read tool runs during the turn and its result goes back to the model. */
export type ReadTool<A = Record<string, unknown>> = ToolBase<A> & {
  kind: "read";
  run(ctx: HarnessContext, args: A): Promise<unknown>;
};

/**
 * A write tool never runs during the turn. The harness validates it and turns
 * it into a proposal; it runs only through confirmProposal, after the person
 * confirms, and then leaves an audit record.
 */
export type WriteTool<A = Record<string, unknown>> = ToolBase<A> & {
  kind: "write";
  /** Validate against current data and describe exactly what confirming will do. */
  describe(ctx: HarnessContext, args: A): Promise<string>;
  /**
   * Makes the change. May return how to undo it: another write tool of the
   * same agent and its arguments, offered in the agent's change list.
   */
  apply(ctx: HarnessContext, args: A): Promise<string | WriteResult>;
};

export type WriteResult = { message: string; undo?: { tool: string; args: Record<string, unknown>; summary: string } };

/** One confirmed change, for the agent's change list. */
export type AgentChange = {
  id: string; tool: string; summary: string; at: Date; by: string | null;
  undo: { summary: string } | null; undoneAt: Date | null;
};

// Tools are heterogeneous; argument types are enforced by each tool's schema.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type HarnessTool = ReadTool<any> | WriteTool<any>;

export type AgentBudget = {
  /** Model steps per run, not counting malformed-response retries. */
  maxSteps: number;
  /** Read-tool executions per run. */
  maxToolCalls: number;
  /** Estimated input plus reserved output tokens per run (the turn budget). */
  maxTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
};

export type Agent = {
  name: string;
  /** Usage purpose label; recorded as metadata.purpose. */
  purpose: string;
  promptVersion: string;
  instructions: string;
  tools: HarnessTool[];
  budget: AgentBudget;
  /** Retries of a malformed provider response (Groq HTTP 400 json_validate_failed / tool_use_failed). */
  retryMalformed: number;
  /**
   * Total time a run may wait in line when the provider rate-limits it (HTTP 429),
   * retrying after the provider's retry-after. 0 or unset: report "busy" at once.
   */
  rateLimitWaitMs?: number;
  /** Which private pilot allowance share the run draws on. */
  allowance: PilotModelPurpose;
  /** Audit action for confirmed writes, e.g. pronto_ai.action_confirmed. */
  auditAction?: string;
  /**
   * Guards against a reply that promises a change to confirm without calling a
   * write tool, which leaves the person with nothing to press. The harness asks
   * the model once more, with only its write tools; if there is still no
   * proposal, the person gets `fallback` instead of the empty promise.
   */
  promiseGuard?: { promises: (text: string) => boolean; fallback: string };
};

export type Proposal = { tool: string; args: Record<string, unknown>; summary: string };

export type ToolTrace = { tool: string; kind: "read" | "write"; outcome: "ok" | "denied" | "invalid" | "failed" | "over_budget" | "proposed"; ms: number };

export type RunFailure = "busy" | "allowance" | "unavailable" | "budget";

export type RunResult =
  | { status: "ok"; text: string; proposal: Proposal | null; steps: number; calls: number; tools: ToolTrace[] }
  | { status: RunFailure; error: unknown; steps: number; calls: number; tools: ToolTrace[] };

/** A single-step agent with no tools that returns one schema-validated value (classification, extraction). */
export type StructuredAgent<T> = {
  name: string;
  purpose: string;
  promptVersion: string;
  instructions: string;
  schema: z.ZodType<T>;
  allowance: PilotModelPurpose;
};
