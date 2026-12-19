import { describe, expect, it } from "vitest";
import { measureStyle, sentencesOf, summarizeStyle } from "@/lib/evals/voice-measures";

describe("voice measures", () => {
  it("measures a formal reply", () => {
    const m = measureStyle(
      "Good evening, and thank you for your message. We would be delighted to welcome you on Saturday. Kindly let us know your preferred time.",
    );
    expect(m.sentences).toBe(3);
    expect(m.emoji).toBe(0);
    expect(m.localShorthand).toBe(0);
    // good evening, thank you for your, we would be delighted, kindly
    expect(m.formalPhrases).toBe(4);
    expect(m.lowercaseStarts).toBe(0);
  });

  it("measures a Singlish texting reply", () => {
    const m = measureStyle("can can, sat 7pm ok one. no corkage lah but outside alcohol cannot hor");
    expect(m.localShorthand).toBe(4);
    expect(m.lowercaseStarts).toBe(1);
    expect(m.formalPhrases).toBe(0);
    expect(m.words).toBeLessThan(15);
  });

  it("counts emoji and exclamations in a bubbly reply", () => {
    const m = measureStyle("Yay!! 🎉 We'd love to have you! See you Saturday ✨");
    expect(m.emoji).toBe(2);
    expect(m.exclamations).toBe(3);
    expect(m.contractions).toBe(1);
  });

  it("doesn't count ordinary words that contain a particle", () => {
    // "lah" inside "Allah", "ah" inside "Ahmad", "hor" inside "horse".
    expect(measureStyle("Ahmad rode a horse past Allahabad.").localShorthand).toBe(0);
  });

  it("splits on sentence ends and line breaks, ignoring emoji-only fragments", () => {
    expect(sentencesOf("Hi there!\nWe open at 10am. 🎉")).toEqual(["Hi there!", "We open at 10am."]);
  });

  it("ignores URLs when deciding whether sentences start lowercase", () => {
    expect(measureStyle("Book here.\nhttps://example.test/book").lowercaseStarts).toBe(0);
  });

  it("summarizes a set of replies", () => {
    const summary = summarizeStyle(["ok can lah", "Thank you! 😊", "We would be delighted."]);
    expect(summary.replies).toBe(3);
    expect(summary.emoji).toBe(1);
    expect(summary.repliesWithEmoji).toBeCloseTo(1 / 3);
    expect(summary.repliesWithLocalShorthand).toBeCloseTo(1 / 3);
    expect(summary.repliesWithFormalPhrases).toBeCloseTo(1 / 3);
    expect(summary.averageWords).toBeCloseTo((3 + 2 + 4) / 3);
  });

  it("handles no replies without dividing by zero", () => {
    expect(summarizeStyle([]).averageWords).toBe(0);
  });
});
