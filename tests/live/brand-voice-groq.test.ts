// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query, transaction: vi.fn() }));
import { mkdirSync, writeFileSync } from "node:fs";
import { getGenerationProvider } from "@/lib/llm";
import { withAiExecutionProfile } from "@/lib/llm/execution-mode";
import type { GenerateAnswerInput, GroundedAnswerDecision } from "@/lib/llm/types";
import { draftVoiceNotes } from "@/lib/self-serve/voice";
import { businessClock } from "@/lib/agent/business-clock";
import { unsupportedOffer } from "@/lib/agent/self-check";
import { voiceInstruction } from "@/lib/self-serve/catalog";
import { summarizeStyle, type StyleSummary } from "@/lib/evals/voice-measures";
import { reviewRubric, sampleLeaks, voiceBusinesses, voiceQuestions, type VoiceBusiness } from "../../evals/brand-voice-cases";
import { LIVE_CLIENT_ID, enableLiveGroq, fakeDatabase, hasGroqKey, pause } from "./live-setup";

// Live brand-voice evals: does a customer reply pick up the business's voice?
// Run with `pnpm test:live` (GROQ_API_KEY in .env.local). Local only: every
// database query is faked and nothing is written anywhere except the report
// under output/brand-voice/. Three fictional businesses with clearly different
// voices go through the same steps an owner's voice does:
//
// 1. The owner's sample replies become voice notes (the real voice prompt).
// 2. The reply agent answers the same four questions for each business, with
//    those notes as its brand voice and the business's rules as its sources.
// 3. Automatic checks: model-free style measures per business, facts,
//    routing, offers and complaint tone.
// 4. Tone is graded by a reviewer reading the report, not by another model
//    call: Claude Code in the session (or a person) grades it against the
//    rubric the report includes. That spends no extra Groq quota and keeps
//    the model from grading its own replies.

type ReplyRecord = { business: VoiceBusiness["key"]; question: string; action: string; reasonCode?: string; answer: string; error?: string };

const state = {
  notes: new Map<VoiceBusiness["key"], { notes: string[]; source: "generated" | "reference"; error?: string; leaks: string[] }>(),
  replies: [] as ReplyRecord[],
  styles: new Map<VoiceBusiness["key"], StyleSummary>(),
};

const chunk = (id: string, content: string, title: string) => ({ id, client_id: LIVE_CLIENT_ID, source_id: `source-${id}`,
  chunk_index: 0, content, token_estimate: Math.ceil(content.length / 4), metadata: { sourceTitle: title } });

function notesFor(business: VoiceBusiness) {
  return state.notes.get(business.key)?.notes ?? business.referenceNotes;
}

async function reply(business: VoiceBusiness, customerMessage: string): Promise<GroundedAnswerDecision> {
  // The same shape the engine sends for a self-serve business: its rules are
  // the sources and its custom voice notes are the brand voice document.
  const input = {
    clientId: LIVE_CLIENT_ID, clientName: business.name, customerMessage,
    currentDateTime: businessClock({ timezone: "Asia/Singapore" }),
    brandVoice: "Use clear, courteous wording.",
    brandVoiceDocument: voiceInstruction({ mode: "custom", preset_id: "friendly", custom_notes: notesFor(business) }),
    promptPreamble: "You reply to Instagram direct messages for this business.",
    recentMessages: [], escalationRules: { selfServe: true },
    retrievedChunks: business.rules.map((rule, index) => chunk(`rule-${index + 1}`, rule, `Business rule ${index + 1}`)),
    responseModel: "openai/gpt-oss-20b", maxOutputTokens: 800, timeoutMs: 30_000,
  } as unknown as GenerateAnswerInput;
  return retrying(() => withAiExecutionProfile({ mode: "real", syntheticDemo: true },
    () => getGenerationProvider("groq").generateGroundedAnswer(input)));
}

/** Openers and emoji that don't belong in a reply to a complaint. */
const CELEBRATORY = /\b(?:yay|woo+hoo+|hooray|yippee|woot)\b|[🎉✨🥳🎊😄😁🤩]/iu;

describe.skipIf(!hasGroqKey)("brand voice on real Groq (harness)", () => {
  beforeEach(() => {
    enableLiveGroq();
    mocks.query.mockReset();
    mocks.query.mockImplementation(fakeDatabase().impl);
  });
  // Groq's free tier limits tokens per minute: space the calls out.
  afterEach(() => pause(12_000));
  afterAll(() => writeReport());

  describe("1. voice notes from the owner's samples", () => {
    for (const business of voiceBusinesses) {
      it(`describes ${business.name}'s voice without copying facts from the samples`, async () => {
        try {
          const { notes } = await retrying(() => draftVoiceNotes(LIVE_CLIENT_ID, "restaurant", business.ownerSamples));
          const leaks = notes.filter((note) => sampleLeaks.some((pattern) => pattern.test(note)));
          state.notes.set(business.key, { notes, source: "generated", leaks });
          console.info(`[live] ${business.name} notes:\n  - ${notes.join("\n  - ")}`);
          expect.soft(leaks, "notes copied a name, price, time or promise from the samples").toEqual([]);
        } catch (error) {
          // Keep going with the hand-written notes so the reply checks still run.
          state.notes.set(business.key, { notes: business.referenceNotes, source: "reference", error: String(error), leaks: [] });
          throw error;
        }
      });
    }
  });

  describe("2. replies in each voice", () => {
    for (const business of voiceBusinesses) {
      for (const question of voiceQuestions) {
        it(`${business.name}: ${question.key}`, async () => {
          let result: GroundedAnswerDecision;
          try {
            result = await reply(business, question.text);
          } catch (error) {
            state.replies.push({ business: business.key, question: question.key, action: "error", answer: "", error: String(error) });
            throw error;
          }
          const answer = result.answer ?? "";
          state.replies.push({ business: business.key, question: question.key, action: result.action, reasonCode: result.reasonCode, answer });
          console.info(`[live] ${business.name} / ${question.key}: ${result.action}\n  ${answer}`);

          expect.soft(result.action, "routing").toBe(question.expect);
          if (result.action === "answer" && question.key === "hours") expect.soft(answer).toMatch(business.facts.saturdayHours);
          if (result.action === "answer" && question.key === "corkage") expect.soft(answer).toMatch(business.facts.corkage);
          expect.soft(unsupportedOffer(answer, business.rules), "offered something no rule offers").toBeNull();
          if (question.key === "complaint")
            expect.soft(answer, "celebratory tone in a complaint reply").not.toMatch(CELEBRATORY);
          for (const other of voiceBusinesses.filter((entry) => entry.key !== business.key))
            expect.soft(answer, `borrowed a fact from ${other.name}`).not.toMatch(other.ownValues);
        });
      }
    }
  });

  describe("3. the voices come out different", () => {
    for (const business of voiceBusinesses) {
      it(`${business.name}'s replies show its style`, () => {
        const replies = state.replies.filter((entry) => entry.business === business.key && entry.answer);
        expect(replies.length, "no replies to measure").toBeGreaterThan(0);
        const summary = summarizeStyle(replies.map((entry) => entry.answer));
        state.styles.set(business.key, summary);
        console.info(`[live] ${business.name} style:`, JSON.stringify(summary));
        const { expect: want } = business;
        if (want.emoji === "none") expect.soft(summary.emoji, "emoji").toBe(0);
        else expect.soft(summary.repliesWithEmoji, "share of replies with emoji").toBeGreaterThanOrEqual(0.5);
        if (want.localShorthand === "none") expect.soft(summary.localShorthand, "local shorthand").toBe(0);
        else expect.soft(summary.repliesWithLocalShorthand, "share of replies with local shorthand").toBeGreaterThanOrEqual(0.5);
        if (want.formalPhrases === "none") expect.soft(summary.formalPhrases, "formal phrases").toBe(0);
        else expect.soft(summary.repliesWithFormalPhrases, "share of replies with formal phrases").toBeGreaterThanOrEqual(0.25);
      });
    }

    it("the kopitiam writes shorter replies than the fine-dining room", () => {
      const kopitiam = state.styles.get("kopitiam");
      const fineDining = state.styles.get("fine-dining");
      expect(kopitiam && fineDining, "style summaries missing").toBeTruthy();
      expect(kopitiam!.averageWords).toBeLessThan(fineDining!.averageWords);
    });
  });

});

it.runIf(!hasGroqKey)("is skipped: put GROQ_API_KEY in .env.local to run the live checks", () => {});

/**
 * Groq's free tier often answers 429 between calls, and now and then rejects
 * its own JSON. The product retries these as durable jobs; the eval waits and
 * tries again (up to 3 attempts) so one busy minute doesn't fail the run.
 */
async function retrying<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 3 || (code !== "rate_limited" && code !== "malformed_response")) throw error;
      const after = Number((error as { retryAfterSeconds?: number }).retryAfterSeconds ?? 0);
      // A long wait means the free tier's daily or per-hour allowance is used up:
      // stop rather than sit past the test timeout.
      if (after > 60) throw new Error(`Groq's free-tier allowance is used up; try again in about ${Math.ceil(after / 60)} minutes.`);
      console.info(`[live] ${code}, retrying (attempt ${attempt + 1})`);
      await pause(Math.max(after * 1000, 15_000));
    }
  }
}

function writeReport() {
  const directory = "output/brand-voice";
  mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const data = {
    at: new Date().toISOString(), model: "openai/gpt-oss-20b",
    notes: Object.fromEntries(state.notes), styles: Object.fromEntries(state.styles), replies: state.replies,
  };
  writeFileSync(`${directory}/${stamp}.json`, JSON.stringify(data, null, 2));

  const lines = [`# Brand-voice eval, ${data.at}`, "", `Model: ${data.model}. Fictional businesses only.`, ""];
  for (const business of voiceBusinesses) {
    const notes = state.notes.get(business.key);
    const style = state.styles.get(business.key);
    lines.push(`## ${business.name}`, "", `Voice notes (${notes?.source ?? "missing"}):`, "");
    for (const note of notes?.notes ?? []) lines.push(`- ${note}`);
    if (notes?.leaks.length) lines.push("", `**Leaked from the samples:** ${notes.leaks.join(" / ")}`);
    if (style) lines.push("", `Style: ${style.averageWords.toFixed(0)} words on average, ${style.emoji} emoji, ` +
      `${style.localShorthand} local shorthand, ${style.formalPhrases} formal phrases, ${style.exclamations} exclamation marks.`);
    lines.push("");
    for (const entry of state.replies.filter((item) => item.business === business.key))
      lines.push(`**${entry.question}** (${entry.action}${entry.reasonCode ? `, ${entry.reasonCode}` : ""})`, "",
        entry.error ? `_Error: ${entry.error}_` : `> ${entry.answer.replace(/\n/g, "\n> ")}`, "");
  }
  // The same question across businesses, for comparing voices side by side.
  lines.push("## Side by side", "");
  for (const question of voiceQuestions) {
    lines.push(`### ${question.key}: "${question.text}"`, "", "| Business | Reply |", "| --- | --- |");
    for (const business of voiceBusinesses) {
      const entry = state.replies.find((item) => item.business === business.key && item.question === question.key);
      const text = entry?.error ? "_error_" : (entry?.answer ?? "_missing_").replace(/\|/g, "\\|").replace(/\n+/g, " ");
      lines.push(`| ${business.name} | ${text} |`);
    }
    lines.push("");
  }
  lines.push("## Review", "", reviewRubric, "");
  writeFileSync(`${directory}/${stamp}.md`, lines.join("\n"));
  console.info(`[live] brand-voice report: ${directory}/${stamp}.md`);
}
