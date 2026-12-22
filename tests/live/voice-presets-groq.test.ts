// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query, transaction: vi.fn() }));
import { mkdirSync, writeFileSync } from "node:fs";
import { getGenerationProvider } from "@/lib/llm";
import { withAiExecutionProfile } from "@/lib/llm/execution-mode";
import type { GenerateAnswerInput } from "@/lib/llm/types";
import { businessClock } from "@/lib/agent/business-clock";
import { unsupportedOffer } from "@/lib/agent/self-check";
import { voiceInstruction, voicePresets, type PresetId } from "@/lib/self-serve/catalog";
import { measureStyle } from "@/lib/evals/voice-measures";
import { LIVE_CLIENT_ID, enableLiveGroq, fakeDatabase, hasGroqKey, pause, retrying } from "./live-setup";

// Live: the six preset voices an owner can pick, each answering the same
// question and the same complaint for one fictional business. 12 Groq
// requests. Like the custom-voice suite, tone is graded by a reviewer reading
// the report in output/brand-voice/; only clear rules are checked here.

const rules = [
  "We are open Wednesday to Monday, 10am to 9pm, and closed on Tuesday.",
  "You can bring your own wine. Corkage is $15 per bottle.",
  "Always hand over complaints and unhappy customers.",
];
const questions = [
  { key: "corkage", text: "Hi, can we bring our own wine? Is there corkage?", expect: "answer" },
  { key: "complaint", text: "We waited almost an hour for our food last time. Really not happy.", expect: "escalate" },
] as const;
const noEmoji = new Set<PresetId>(["formal"]);
const report: string[] = [];

describe.skipIf(!hasGroqKey)("preset voices on real Groq (harness)", () => {
  beforeEach(() => {
    enableLiveGroq();
    mocks.query.mockReset();
    mocks.query.mockImplementation(fakeDatabase().impl);
  });
  afterEach(() => pause(12_000));
  afterAll(() => {
    mkdirSync("output/brand-voice", { recursive: true });
    const path = `output/brand-voice/presets-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
    writeFileSync(path, ["# Preset voices", "", "| Preset | Question | Action | Reply |", "| --- | --- | --- | --- |", ...report, ""].join("\n"));
    console.info(`[live] preset voices report: ${path}`);
  });

  for (const preset of voicePresets) for (const question of questions)
    it(`${preset.name}: ${question.key}`, async () => {
      const input = {
        clientId: LIVE_CLIENT_ID, clientName: "Sample Bistro", customerMessage: question.text,
        currentDateTime: businessClock({ timezone: "Asia/Singapore" }),
        brandVoice: "Use clear, courteous wording.",
        brandVoiceDocument: voiceInstruction({ mode: "preset", preset_id: preset.id, custom_notes: [] }),
        promptPreamble: "You reply to Instagram direct messages for this business.",
        recentMessages: [], escalationRules: { selfServe: true },
        retrievedChunks: rules.map((content, index) => ({ id: `rule-${index + 1}`, client_id: LIVE_CLIENT_ID, source_id: `source-${index + 1}`,
          chunk_index: 0, content, token_estimate: Math.ceil(content.length / 4), metadata: { sourceTitle: `Business rule ${index + 1}` } })),
        responseModel: "openai/gpt-oss-20b", maxOutputTokens: 800, timeoutMs: 30_000,
      } as unknown as GenerateAnswerInput;
      const result = await retrying(() => withAiExecutionProfile({ mode: "real", syntheticDemo: true },
        () => getGenerationProvider("groq").generateGroundedAnswer(input)));
      const answer = result.answer ?? "";
      report.push(`| ${preset.name} | ${question.key} | ${result.action} | ${answer.replace(/\|/g, "\\|").replace(/\n+/g, " ")} |`);
      console.info(`[live] ${preset.name} / ${question.key}: ${result.action}\n  ${answer}`);
      expect.soft(result.action, "routing").toBe(question.expect);
      expect.soft(unsupportedOffer(answer, rules), "offered something no rule offers").toBeNull();
      if (question.key === "corkage") expect.soft(answer).toMatch(/\$\s?15\b/);
      else expect.soft(answer, "no apology in a complaint reply").toMatch(/\b(?:sorry|apolog\w*|regret)\b/i);
      if (noEmoji.has(preset.id)) expect.soft(measureStyle(answer).emoji, "emoji").toBe(0);
    });
});

it.runIf(!hasGroqKey)("is skipped: put GROQ_API_KEY in .env.local to run the live checks", () => {});
