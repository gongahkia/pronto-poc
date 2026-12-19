import { describe, expect, it } from "vitest";
import { evaluatePostGenerationSelfCheck, unsupportedOffer } from "@/lib/agent/self-check";
import { handoffReplyFromDecision } from "@/lib/agent/handoff-intake";
import type { GroundedAnswerDecision } from "@/lib/llm/types";
import type { KnowledgeChunk } from "@/lib/types";

// Brand voice can't create offers: the brand-voice eval caught a café voice
// (whose owner once gave a free dessert) promising "On us for the next visit!"
// in a complaint handover.

const chunk = (id: string, content: string): KnowledgeChunk => ({ id, client_id: "tenant", source_id: id,
  chunk_index: 0, content, token_estimate: 10, metadata: {} }) as KnowledgeChunk;
const decision = (answer: string, action: "answer" | "escalate" = "answer", citedChunkIds = ["corkage"]) =>
  ({ action, answer, citedChunkIds, confidence: 0.9, reasonCode: "test", reasonDetail: "test" }) as GroundedAnswerDecision;
const corkage = chunk("corkage", "You can bring your own wine. Corkage is $15 per bottle.");

describe("offers in replies", () => {
  it.each([
    "Next round of desserts is on us!",
    "We'd love to offer you a complimentary drink.",
    "Here's a 10% discount for your next visit.",
    "We'll send you a voucher.",
    "We'll compensate you for the wait.",
    "Your next coffee is free of charge.",
    "Have a free dessert on your next visit!",
  ])("flags an offer no source makes: %s", (answer) => {
    expect(unsupportedOffer(answer, [corkage.content])).not.toBeNull();
  });

  it.each([
    "Sorry, we can't offer a discount on corkage.",
    "We don't do vouchers, sorry.",
    "Gluten-free cakes are available.",
    "Corkage is $15 per bottle.",
  ])("passes text that offers nothing: %s", (answer) => {
    expect(unsupportedOffer(answer, [corkage.content])).toBeNull();
  });

  it("still flags an offer after an \"Oh no\" apology", () => {
    expect(unsupportedOffer("Oh no, so sorry! Dessert is on us next time.", [])).toBe("on us");
  });

  it("passes an offer that a cited business rule makes", () => {
    const rule = chunk("birthday", "Birthday guests get a complimentary slice of cake.");
    expect(unsupportedOffer("Happy birthday! You'll get a complimentary slice of cake.", [rule.content])).toBeNull();
  });

  it("fails a cited answer that adds an offer", () => {
    const result = evaluatePostGenerationSelfCheck({ decision: decision("Corkage is $15 per bottle, and the first bottle is on us!"),
      retrievedChunks: [corkage] });
    expect(result.passed).toBe(false);
    expect(result.reasonCode).toBe("post_check_unsupported_offer");
  });

  it("won't reuse a handover acknowledgement that promises something on us", () => {
    const reply = handoffReplyFromDecision({
      decision: decision("We're so sorry about the wait. Our team will look into this. On us for the next visit!", "escalate", []),
      chunks: [corkage], customerMessage: "We waited an hour for our food.", askForDetails: false,
      provider: "groq", model: "openai/gpt-oss-20b", retrievalMode: "test",
    });
    expect(reply).toBeNull();
  });

  it("still reuses a plain handover acknowledgement", () => {
    const reply = handoffReplyFromDecision({
      decision: decision("We're so sorry about the wait. Our team will look into this and get back to you soon.", "escalate", []),
      chunks: [corkage], customerMessage: "We waited an hour for our food.", askForDetails: false,
      provider: "groq", model: "openai/gpt-oss-20b", retrievalMode: "test",
    });
    expect(reply?.body).toMatch(/our team/i);
  });
});
