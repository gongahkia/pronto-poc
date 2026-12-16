import { REPLY_AGENT } from "@/lib/agent/reply-agent";
import { prontoAiAgent } from "@/lib/pronto-ai/assistant";
import { triageAgent } from "@/lib/self-serve/triage-agent";
import { gapAgent } from "@/lib/pronto-ai/notices";
import type { HarnessTool } from "./types";

// Every agent on the shared harness, in one place: who it talks to and which
// tools it may call. Each business runs these same definitions with its own
// rules, knowledge, voice and model, scoped to its own data.
//
// - Customer agent: talks to a business's customers on Instagram. Triage
//   decides whether to hand over, then the reply agent answers. Customer text
//   is untrusted, so this side never holds tools that change setup.
// - Owner agent (Pronto AI): talks to the business's owner and staff in the
//   business site. It reads, and proposes setup changes the owner confirms.

export type AgentSide = "customer" | "owner";

export type RegisteredAgent = {
  side: AgentSide;
  /** The harness agent name, as logged in harness.run and decision traces. */
  name: string;
  /** Usage purpose recorded on agent_usage_events. */
  purpose: string;
  /** What it does, for the docs and the admin. */
  job: string;
  tools: HarnessTool[];
};

export const agentRegistry: RegisteredAgent[] = [
  { side: "customer", name: triageAgent.name, purpose: triageAgent.purpose, tools: [],
    job: "Decides whether a customer's message goes to the team, from the owner's business rules." },
  { side: "customer", name: REPLY_AGENT.name, purpose: REPLY_AGENT.purpose, tools: [],
    job: "Answers the customer from the business's rules and knowledge, then passes Pronto's grounding and guardrail checks." },
  { side: "owner", name: prontoAiAgent.name, purpose: prontoAiAgent.purpose, tools: prontoAiAgent.tools,
    job: "Pronto AI: helps the owner use Pronto, reads their chats and rules, and proposes setup changes they confirm." },
  { side: "owner", name: gapAgent.name, purpose: gapAgent.purpose, tools: [],
    job: "Groups customer questions the rules didn't cover into gaps, which Pronto AI raises in the owner's chat." },
];

/** Which tools an agent may call, by kind. */
export function agentTools(name: string) {
  const agent = agentRegistry.find(entry => entry.name === name);
  if (!agent) throw new Error(`Unknown agent: ${name}`);
  return {
    read: agent.tools.filter(tool => tool.kind === "read").map(tool => tool.name),
    write: agent.tools.filter(tool => tool.kind === "write").map(tool => tool.name),
  };
}
