import type { SessionUser } from "@/lib/auth";
import type { Agent, HarnessTool } from "@/lib/harness/types";
import { confirmProposal, listAgentChanges, undoAgentChange } from "@/lib/harness/run";
import { prontoAiTools } from "@/lib/pronto-ai/tools";

// Setup changes an operator makes for a business from Claude, through the ops
// MCP. They are Pronto AI's own write tools, so they check current data the
// same way, but are allowed to operators and audited apart from the owner's
// changes, each with a one-step undo.

export const OPS_CHANGE_AUDIT_ACTION = "operator_mcp.change";

/** Pronto AI write tools an operator may run for a business. Pausing has work_action; alert contacts stay the owner's. */
export const OPS_CHANGE_TOOLS = ["add_rule", "remove_rule", "dismiss_gap", "set_brand_voice", "add_source_url", "remove_source", "retry_source"] as const;

const operatorOnly = async (ctx: { user?: SessionUser }) => ctx.user?.role === "operator";

const opsTools: HarnessTool[] = prontoAiTools
  .filter((tool) => tool.kind === "write" && (OPS_CHANGE_TOOLS as readonly string[]).includes(tool.name))
  .map((tool) => ({ ...tool, permission: operatorOnly }) as HarnessTool);

/** Not a model agent: a registry of the tools above, for confirm, audit and undo. */
const opsAgent: Agent = {
  name: "ops_changes", purpose: "operator_mcp", promptVersion: "ops-changes-v1", instructions: "",
  tools: opsTools, retryMalformed: 0, allowance: "owner_work", auditAction: OPS_CHANGE_AUDIT_ACTION,
  budget: { maxSteps: 0, maxToolCalls: 0, maxTokens: 0, maxOutputTokens: 0, timeoutMs: 0 },
};

/** What a change would do, without making it. */
export async function previewOpsChange(user: SessionUser, clientId: string, tool: string, args: Record<string, unknown>) {
  const found = opsTools.find((t) => t.name === tool);
  if (!found || found.kind !== "write") throw new Error(`Unknown change: ${tool}. Use one of ${OPS_CHANGE_TOOLS.join(", ")}.`);
  return { wouldDo: await found.describe({ clientId, user }, found.parameters.parse(args)) };
}

export async function makeOpsChange(user: SessionUser, clientId: string, tool: string, args: Record<string, unknown>) {
  return { done: await confirmProposal(opsAgent, { clientId, user }, tool, args) };
}

export function listOpsChanges(user: SessionUser, clientId: string) {
  return listAgentChanges(opsAgent, { clientId, user }, 20);
}

export async function undoOpsChange(user: SessionUser, clientId: string, changeId: string) {
  return { done: await undoAgentChange(opsAgent, { clientId, user }, changeId) };
}

/** Describes each change tool's arguments, for the MCP tool description. */
export function opsChangeHelp() {
  return opsTools.map((t) => `${t.name}: ${t.description}`).join(" | ");
}
