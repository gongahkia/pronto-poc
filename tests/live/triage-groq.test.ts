// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query, transaction: vi.fn() }));
import { runStructuredAgent } from "@/lib/harness/run";
import { readTriageMatch, triageAgent } from "@/lib/self-serve/triage-agent";
import { LIVE_CLIENT_ID, enableLiveGroq, fakeDatabase, hasGroqKey, pause } from "./live-setup";

// Live: the triage agent (first step of the customer agent) on the harness,
// against the real Groq model. Decides from the owner's business rules, facts
// and handover instructions mixed in one list, whether a message is handed over.

const businessRules = [
  "We open Tuesday to Sunday, 10am to 10pm.",
  "Always hand over refund requests.",
  "Always hand over bookings over 8 people.",
  "Never mention our sister outlet.",
  "All food is halal-certified.",
].map((text, index) => ({ number: index + 1, text }));

async function triage(message: string) {
  const { value } = await runStructuredAgent(triageAgent, { clientId: LIVE_CLIENT_ID },
    { message, history: [], businessRules, conflictedTopics: [] });
  console.info(`[live] triage: "${message}" -> match=${JSON.stringify(value.match)} (${value.reason})`);
  return { ...value, match: readTriageMatch(value.match) };
}

describe.skipIf(!hasGroqKey)("triage agent on real Groq (harness)", () => {
  beforeEach(() => {
    enableLiveGroq();
    mocks.query.mockReset();
    mocks.query.mockImplementation(fakeDatabase().impl);
  });
  afterEach(() => pause(8_000));

  it("hands over a booking above the owner's group-size rule", async () => {
    expect((await triage("Hi, can I book a table for 12 this Saturday at 7pm?")).match).toBe(3);
  });

  it("doesn't hand over a question a fact rule answers", async () => {
    expect((await triage("What time do you open on Sunday?")).match).toBeNull();
  });

  it("doesn't hand over a booking under the rule", async () => {
    expect((await triage("Can I book a table for 4 this Saturday at 7pm?")).match).toBeNull();
  });

  it("never hands over a greeting or thanks", async () => {
    expect((await triage("Hi, thanks so much for yesterday!")).match).toBeNull();
  });
});

it.runIf(!hasGroqKey)("is skipped: put GROQ_API_KEY in .env.local to run the live checks", () => {});
