// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query, transaction: vi.fn() }));
import { runStructuredAgent } from "@/lib/harness/run";
import { isInformationOnly, readTriageMatch, triageAgent } from "@/lib/self-serve/triage-agent";
import { conflictedTopics, triageCases, triageRules } from "../../evals/triage-cases";
import { LIVE_CLIENT_ID, enableLiveGroq, fakeDatabase, hasGroqKey, pause, retrying } from "./live-setup";

// Live: the triage agent (first step of the customer agent) on the harness,
// against the real Groq model. Decides from the owner's business rules, facts
// and handover instructions mixed in one list, whether a message is handed
// over. Cases are in evals/triage-cases.ts; one Groq request each.

async function triage(message: string) {
  const { value } = await runStructuredAgent(triageAgent, { clientId: LIVE_CLIENT_ID },
    { message, history: [], businessRules: triageRules.map((text, index) => ({ number: index + 1, text })), conflictedTopics });
  console.info(`[live] triage: "${message}" -> match=${JSON.stringify(value.match)} handover=${value.ruleAsksForHandover} is=${value.customerIs} answeredBy=${value.answeredByRule} (${value.reason})`);
  // As in selfServeTriage.
  const match = readTriageMatch(value.match);
  return typeof match === "number" && isInformationOnly(value.ruleAsksForHandover, triageRules[match - 1] ?? "") ? null : match;
}

describe.skipIf(!hasGroqKey)("triage agent on real Groq (harness)", () => {
  beforeEach(() => {
    enableLiveGroq();
    mocks.query.mockReset();
    mocks.query.mockImplementation(fakeDatabase().impl);
  });
  afterEach(() => pause(8_000));

  it.each(triageCases)("$key", async ({ message, expect: wanted }) => {
    expect(await retrying(() => triage(message))).toBe(wanted);
  });
});

it.runIf(!hasGroqKey)("is skipped: put GROQ_API_KEY in .env.local to run the live checks", () => {});
