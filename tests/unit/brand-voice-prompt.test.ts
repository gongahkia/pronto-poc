import { describe, expect, it } from "vitest";
import { prepareGenerationInput } from "@/lib/llm/prompt-budget";
import { buildGroundedAnswerInstructions } from "@/lib/llm/prompt";
import { DEFAULT_AGENT_MAX_PROMPT_TOKENS } from "@/lib/agent/runtime-limits";
import { voiceInstruction, voicePresets } from "@/lib/self-serve/catalog";
import type { GenerateAnswerInput } from "@/lib/llm/types";

// The brand-voice evals assume the owner's voice reaches the customer reply
// prompt whole. These check that it does under the default prompt budget, and
// pin down what is kept when the prompt is too full.

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// The longest custom voice an owner can save: 8 notes of 240 characters.
const longestNotes = Array.from({ length: 8 }, (_, index) =>
  `Note ${index + 1}: ${"keep replies short, warm and in lowercase with the odd emoji ".repeat(4)}`.slice(0, 240));
const longestVoice = voiceInstruction({ mode: "custom", preset_id: "friendly", custom_notes: longestNotes });

const chunk = (id: string, content: string) => ({ id, source_id: id, client_id: "tenant", chunk_index: 0,
  content, token_estimate: Math.ceil(content.length / 4), metadata: {} });

const base: GenerateAnswerInput = {
  clientName: "Sample Bistro", brandVoice: "Be concise.", promptPreamble: "Use approved facts.",
  customerMessage: "What time do you open on Saturday?", recentMessages: [], responseModel: "openai/gpt-oss-20b",
  maxPromptTokens: DEFAULT_AGENT_MAX_PROMPT_TOKENS, brandVoiceDocument: longestVoice, escalationRules: { selfServe: true },
  retrievedChunks: [chunk("hours", "We open Tuesday to Sunday, 10am to 10pm.")],
};

describe("brand voice in the reply prompt", () => {
  it("keeps the longest custom voice whole under the default budget", () => {
    const prompt = buildGroundedAnswerInstructions(prepareGenerationInput(base).input);
    for (const note of longestNotes) expect(prompt).toContain(escape(note));
    expect(prompt).not.toContain("[truncated]");
  });

  it("keeps every preset voice whole", () => {
    for (const preset of voicePresets) {
      const voice = voiceInstruction({ mode: "preset", preset_id: preset.id, custom_notes: [] });
      const prompt = buildGroundedAnswerInstructions(prepareGenerationInput({ ...base, brandVoiceDocument: voice }).input);
      expect(prompt).toContain(escape(preset.instruction));
    }
  });

  it("drops extra sources and history before it touches the voice", () => {
    const busy: GenerateAnswerInput = { ...base,
      retrievedChunks: [base.retrievedChunks[0], ...Array.from({ length: 12 }, (_, i) => chunk(`rule-${i}`, "Another business rule. ".repeat(60)))],
      recentMessages: Array.from({ length: 10 }, () => ({ senderRole: "customer", body: "Earlier message. ".repeat(40) })) };
    const packed = prepareGenerationInput(busy);
    expect(packed.input.retrievedChunks.length).toBeLessThan(busy.retrievedChunks.length);
    expect(packed.input.brandVoiceDocument).toBe(longestVoice);
  });

  it("as a last resort cuts the voice to its first 400 characters, keeping the opening notes", () => {
    // A budget so tight that only the policy, one source and a short voice fit.
    const tight = { ...base, maxPromptTokens: estimateFloor(base) };
    const packed = prepareGenerationInput(tight);
    expect(packed.input.brandVoiceDocument).toBe(longestVoice.slice(0, 400));
    expect(packed.input.brandVoiceDocument).toContain(longestNotes[0]);
  });
});

/** The smallest budget that still fits the prompt once the voice is cut to 400 characters. */
function estimateFloor(input: GenerateAnswerInput) {
  const cut = { ...input, brandVoiceDocument: longestVoice.slice(0, 400) };
  for (let limit = 1000; limit < DEFAULT_AGENT_MAX_PROMPT_TOKENS; limit += 10) {
    try {
      prepareGenerationInput({ ...cut, maxPromptTokens: limit });
      return limit;
    } catch {
      // Too small: try a larger budget.
    }
  }
  throw new Error("No budget fits the cut voice.");
}
