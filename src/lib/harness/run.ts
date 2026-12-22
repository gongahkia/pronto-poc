import { z } from "zod";
import { logInfo, logWarn } from "@/lib/logger";
import { recordAuditLog } from "@/lib/audit";
import { query } from "@/lib/db";
import { PilotModelAllowanceError } from "@/lib/private-pilot";
import { ProviderRequestError } from "@/lib/llm/errors";
import { TurnBudgetExceededError, withAgentTurn } from "@/lib/agent/turn-budget";
import { callModel, type ModelSession } from "./model";
import { runStructured } from "./structured";
import type {
  Agent, AgentChange, HarnessContext, HarnessTool, ModelMessage, Proposal, RunFailure, RunResult, StructuredAgent, ToolSpec, ToolTrace,
} from "./types";

/** A tool-level refusal the caller can show as-is (permission, stale data). */
export class HarnessToolError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); this.name = "HarnessToolError"; }
}

export const toolSpecs = (tools: HarnessTool[]): ToolSpec[] => tools.map(tool => ({
  name: tool.name, description: tool.description,
  parameters: z.toJSONSchema(tool.parameters, { io: "input" }) as Record<string, unknown>,
}));

/** The tenant is fixed by the session, never by the model: a mismatched user is refused before any call. */
function assertTenant(ctx: HarnessContext) {
  if (!ctx.clientId) throw new HarnessToolError("A business is required.", 403);
  // Operators act for any business (the ops MCP); each tool still checks its own permission.
  if (ctx.user && ctx.user.role !== "operator" && (ctx.user.role !== "client" || ctx.user.clientId !== ctx.clientId))
    throw new HarnessToolError("This account cannot act for that business.", 403);
}

/**
 * Tools that change a business's setup only reach agents acting for a
 * signed-in person. A customer-facing run (no user) carrying one is refused
 * outright, so customer text can never steer a setup change.
 */
export function assertWriteToolsHaveOwner(agent: Pick<Agent, "name" | "tools">, ctx: HarnessContext) {
  if (!ctx.user && agent.tools.some(tool => tool.kind === "write"))
    throw new HarnessToolError(`The ${agent.name} agent has setup tools and needs a signed-in owner.`, 403);
}

export function classifyFailure(error: unknown): RunFailure {
  if (error instanceof PilotModelAllowanceError) return "allowance";
  if (error instanceof ProviderRequestError && error.code === "rate_limited") return "busy";
  if (error instanceof TurnBudgetExceededError) return "budget";
  return "unavailable";
}

const MAX_RATE_LIMIT_WAITS = 4;

const PROPOSAL_NOTE = "The owner now sees a confirmation card for this change and decides. Reply briefly saying what you suggest and that they can confirm it below; never claim it is done. Do not call more tools.";

const PROMISE_NOTE = "Your last reply tells the owner there is a change to confirm, but you called no write tool, so they see no confirmation card. If the owner asked for this change or agreed to it, call the matching write tool now. Otherwise, reply again without mentioning anything to confirm.";

/**
 * Runs one agent turn: model steps with native tool calls until the model
 * answers, within step, tool-call, token and deadline budgets. Read tools run
 * with tenant and permission checks; write tools become a proposal that only
 * confirmProposal can apply. Failures come back classified, never thrown,
 * except a tenant mismatch.
 */
export async function runAgent(agent: Agent, ctx: HarnessContext, conversation: ModelMessage[],
  options: { context?: string } = {}): Promise<RunResult> {
  assertTenant(ctx);
  assertWriteToolsHaveOwner(agent, ctx);
  const started = Date.now();
  const tools: ToolTrace[] = [];
  let steps = 0, calls = 0;
  const finish = (result: RunResult): RunResult => {
    (result.status === "ok" ? logInfo : logWarn)("harness.run", {
      agent: agent.name, clientId: ctx.clientId, requestId: ctx.requestId, status: result.status, steps, calls,
      tools: tools.map(t => `${t.tool}:${t.outcome}`), proposed: result.status === "ok" ? result.proposal?.tool ?? null : null,
      ms: Date.now() - started,
      ...(result.status !== "ok" ? { error: result.error } : {}),
    });
    return result;
  };
  try {
    return finish(await withAgentTurn(async () => {
      const session: ModelSession = {};
      const specs = toolSpecs(agent.tools);
      const writeSpecs = toolSpecs(agent.tools.filter(tool => tool.kind === "write"));
      const messages: ModelMessage[] = [
        { role: "system", content: options.context ? `${agent.instructions}\n\n${options.context}` : agent.instructions },
        ...conversation,
      ];
      let reads = 0, retries = 0, waits = 0, waitedMs = 0;
      let proposal: Proposal | null = null;
      // Set once the model has been asked to turn a promised change into a real proposal.
      let promiseChecked = false;
      while (steps < agent.budget.maxSteps) {
        // A proposal ends the turn, so the promise check may still use a tool on the last step.
        const last = steps === agent.budget.maxSteps - 1 && !promiseChecked;
        const offered = promiseChecked ? writeSpecs : specs;
        let response;
        try {
          calls++;
          response = await callModel({
            clientId: ctx.clientId, purpose: agent.purpose, stage: agent.name, promptVersion: agent.promptVersion, messages,
            ...(offered.length ? { tools: offered, toolChoice: last || proposal ? "none" as const : "auto" as const } : {}),
            maxOutputTokens: agent.budget.maxOutputTokens,
          }, session);
        } catch (error) {
          if (error instanceof ProviderRequestError && error.code === "malformed_response" && retries < agent.retryMalformed) {
            retries++;
            logWarn("harness.malformed_retry", { agent: agent.name, clientId: ctx.clientId, step: steps, retries });
            continue;
          }
          // Rate-limited: wait our turn (the provider's retry-after) instead of giving up.
          if (error instanceof ProviderRequestError && error.code === "rate_limited" && waits < MAX_RATE_LIMIT_WAITS) {
            const delayMs = Math.min(Math.max((error.retryAfterSeconds ?? 2) * 1000, 1000), 10000);
            if (waitedMs + delayMs <= (agent.rateLimitWaitMs ?? 0)) {
              waits++;
              waitedMs += delayMs;
              logInfo("harness.rate_limit_wait", { agent: agent.name, clientId: ctx.clientId, step: steps, waits, delayMs });
              await new Promise((done) => setTimeout(done, delayMs));
              continue;
            }
          }
          throw error;
        }
        steps++;
        // A tool call after we asked for none (or on the last step) is ignored: answer with what we have.
        const toolCalls = last || proposal ? [] : response.toolCalls;
        if (!toolCalls.length) {
          const text = response.content ?? "";
          if (proposal || !agent.promiseGuard?.promises(text)) return { status: "ok" as const, text, proposal, steps, calls, tools };
          const retry = !promiseChecked && steps < agent.budget.maxSteps && writeSpecs.length > 0;
          logWarn("harness.promise_without_proposal", { agent: agent.name, clientId: ctx.clientId, step: steps, retry });
          if (!retry) return { status: "ok" as const, text: agent.promiseGuard.fallback, proposal, steps, calls, tools };
          promiseChecked = true;
          messages.push({ role: "assistant", content: text }, { role: "system", content: PROMISE_NOTE });
          continue;
        }
        messages.push({ role: "assistant", content: response.content, tool_calls: toolCalls });
        for (const call of toolCalls) {
          const t0 = Date.now();
          const { result, outcome, kind, made } = await executeToolCall(agent, ctx, call.name, call.arguments,
            { readsLeft: agent.budget.maxToolCalls - reads, proposalTaken: Boolean(proposal) });
          if (outcome === "ok" && kind === "read") reads++;
          if (made) proposal = made;
          tools.push({ tool: call.name, kind, outcome, ms: Date.now() - t0 });
          messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        }
        // The model wrote its reply alongside the proposal: no extra step needed.
        if (proposal && response.content?.trim())
          return { status: "ok" as const, text: response.content, proposal, steps, calls, tools };
      }
      if (proposal) return { status: "ok" as const, text: "", proposal, steps, calls, tools };
      if (promiseChecked && agent.promiseGuard)
        return { status: "ok" as const, text: agent.promiseGuard.fallback, proposal, steps, calls, tools };
      return { status: "budget" as const, error: new TurnBudgetExceededError("calls"), steps, calls, tools };
    }, { clientId: ctx.clientId, timeoutMs: agent.budget.timeoutMs, maxCalls: agent.budget.maxSteps + agent.retryMalformed + (agent.rateLimitWaitMs ? MAX_RATE_LIMIT_WAITS : 0),
      maxTokens: agent.budget.maxTokens, purpose: agent.allowance }));
  } catch (error) {
    if (error instanceof HarnessToolError) throw error;
    return finish({ status: classifyFailure(error), error, steps, calls, tools });
  }
}

async function executeToolCall(agent: Agent, ctx: HarnessContext, name: string, rawArgs: string,
  state: { readsLeft: number; proposalTaken: boolean },
): Promise<{ result: unknown; outcome: ToolTrace["outcome"]; kind: "read" | "write"; made?: Proposal }> {
  const tool = agent.tools.find(t => t.name === name);
  if (!tool) return { result: { error: `There is no tool called ${name.slice(0, 60)}.` }, outcome: "invalid", kind: "read" };
  let args: unknown;
  try { args = rawArgs.trim() ? JSON.parse(rawArgs) : {}; } catch {
    return { result: { error: "The tool arguments were not valid JSON." }, outcome: "invalid", kind: tool.kind };
  }
  const parsed = tool.parameters.safeParse(args);
  if (!parsed.success)
    return { result: { error: `Invalid arguments: ${parsed.error.issues.map(i => `${i.path.join(".") || "input"} ${i.message}`).join("; ").slice(0, 300)}` },
      outcome: "invalid", kind: tool.kind };
  if (!await tool.permission(ctx))
    return { result: { error: tool.deniedMessage ?? "This account does not have permission for that." }, outcome: "denied", kind: tool.kind };
  if (tool.kind === "read") {
    if (state.readsLeft <= 0) return { result: { error: "No more lookups this turn. Answer with what you have." }, outcome: "over_budget", kind: "read" };
    try { return { result: await tool.run(ctx, parsed.data), outcome: "ok", kind: "read" }; }
    catch (error) {
      logWarn("harness.tool_failed", { agent: agent.name, clientId: ctx.clientId, tool: tool.name, error });
      return { result: { error: "That lookup failed." }, outcome: "failed", kind: "read" };
    }
  }
  if (state.proposalTaken) return { result: { error: "Only one change can be proposed per turn." }, outcome: "over_budget", kind: "write" };
  try {
    const summary = await tool.describe(ctx, parsed.data);
    const made = { tool: tool.name, args: parsed.data as Record<string, unknown>, summary };
    return { result: { proposed: true, summary, note: PROPOSAL_NOTE }, outcome: "proposed", kind: "write", made };
  } catch (error) {
    logInfo("harness.proposal_invalid", { agent: agent.name, clientId: ctx.clientId, tool: tool.name, error });
    return { result: { error: error instanceof HarnessToolError ? error.message : "That change is not possible." }, outcome: "invalid", kind: "write" };
  }
}

/**
 * Applies a write the person confirmed: re-validates the arguments, re-checks
 * permission against current data, runs the tool and records an audit entry.
 */
export async function confirmProposal(agent: Agent, ctx: HarnessContext, name: string, rawArgs: Record<string, unknown>,
  options: { undoOf?: string } = {}): Promise<string> {
  assertTenant(ctx);
  if (!ctx.user) throw new HarnessToolError("Sign in to confirm changes.", 401);
  const tool = agent.tools.find(t => t.name === name);
  if (!tool || tool.kind !== "write") throw new HarnessToolError("That change is not available.", 400);
  if (!await tool.permission(ctx))
    throw new HarnessToolError("Your account does not have permission to make this change.", 403);
  const args = tool.parameters.parse(rawArgs);
  const summary = await tool.describe(ctx, args);
  const applied = await tool.apply(ctx, args);
  const result = typeof applied === "string" ? { message: applied } : applied;
  if (agent.auditAction)
    await recordAuditLog({ clientId: ctx.clientId, actorUserId: ctx.user.userId, action: agent.auditAction,
      targetType: "client", targetId: ctx.clientId,
      metadata: { tool: tool.name, summary, ...(result.undo ? { undo: result.undo } : {}), ...(options.undoOf ? { undoOf: options.undoOf } : {}) } });
  logInfo("harness.write_confirmed", { agent: agent.name, clientId: ctx.clientId, tool: tool.name });
  return result.message;
}

/** The agent's confirmed changes for this business, newest first, with any undo still available. */
export async function listAgentChanges(agent: Pick<Agent, "auditAction">, ctx: HarnessContext, limit = 30): Promise<AgentChange[]> {
  assertTenant(ctx);
  if (!agent.auditAction) return [];
  const rows = (await query<{ id: string; metadata: { tool: string; summary?: string; undo?: { summary: string } };
    created_at: Date; by: string | null; undone_at: Date | null }>(
    `select a.id,a.metadata,a.created_at,u.name by,
        (select min(b.created_at) from audit_logs b where b.client_id=a.client_id and b.action=$2
          and b.metadata->>'undoOf'=a.id::text) undone_at
       from audit_logs a left join users u on u.id=a.actor_user_id
      where a.client_id=$1 and a.action=$2 order by a.created_at desc limit $3`,
    [ctx.clientId, agent.auditAction, Math.min(Math.max(limit, 1), 100)])).rows;
  return rows.map(row => ({
    id: row.id, tool: row.metadata.tool, summary: row.metadata.summary ?? row.metadata.tool, at: row.created_at, by: row.by,
    undo: row.metadata.undo && !row.undone_at ? { summary: row.metadata.undo.summary } : null, undoneAt: row.undone_at,
  }));
}

/**
 * Undoes one confirmed change by running its recorded inverse through
 * confirmProposal, so permission and current data are checked again, and
 * links the new audit entry to the original. Each change undoes once.
 */
export async function undoAgentChange(agent: Agent, ctx: HarnessContext, changeId: string): Promise<string> {
  assertTenant(ctx);
  if (!agent.auditAction) throw new HarnessToolError("This agent's changes cannot be undone.", 400);
  const row = (await query<{ metadata: { undo?: { tool: string; args: Record<string, unknown> } }; undone: boolean }>(
    `select a.metadata, exists(select 1 from audit_logs b where b.client_id=a.client_id and b.action=a.action
        and b.metadata->>'undoOf'=a.id::text) undone
       from audit_logs a where a.client_id=$1 and a.action=$2 and a.id=$3`,
    [ctx.clientId, agent.auditAction, changeId])).rows[0];
  if (!row) throw new HarnessToolError("That change was not found.", 404);
  if (row.undone) throw new HarnessToolError("That change was already undone.", 409);
  if (!row.metadata.undo) throw new HarnessToolError("That change can’t be undone here.", 400);
  return confirmProposal(agent, ctx, row.metadata.undo.tool, row.metadata.undo.args, { undoOf: changeId });
}

/**
 * Runs a structured agent once. Inside a customer turn it joins that turn's
 * budget and allowance; its result is still checked by the caller.
 */
export async function runStructuredAgent<T>(agent: StructuredAgent<T>, ctx: HarnessContext, data: unknown): Promise<{ value: T; model: string }> {
  assertTenant(ctx);
  const started = Date.now();
  try {
    const result = await runStructured(ctx.clientId, agent.name, agent.instructions, data, agent.schema,
      { usagePurpose: agent.purpose, promptVersion: agent.promptVersion, allowance: agent.allowance });
    logInfo("harness.run", { agent: agent.name, clientId: ctx.clientId, requestId: ctx.requestId, status: "ok", steps: 1, ms: Date.now() - started });
    return result;
  } catch (error) {
    logWarn("harness.run", { agent: agent.name, clientId: ctx.clientId, requestId: ctx.requestId, status: classifyFailure(error),
      steps: 1, ms: Date.now() - started, error });
    throw error;
  }
}
