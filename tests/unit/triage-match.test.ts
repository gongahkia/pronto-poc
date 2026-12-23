import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isInformationOnly, readTriageMatch, triageAgent } from "@/lib/self-serve/triage-agent";
import { defaultHandoverRules } from "@/lib/self-serve/catalog";

describe("triage match", () => {
  it("reads the model's string answer as a line, a conflict or no match", () => {
    expect(readTriageMatch("2")).toBe(2);
    expect(readTriageMatch("Line 3")).toBe(3);
    expect(readTriageMatch("conflict")).toBe("conflict");
    expect(readTriageMatch("none")).toBeNull();
    expect(readTriageMatch(null)).toBeNull();
    expect(readTriageMatch(4)).toBe(4);
    for (const bad of ["0", "-1", "maybe", "2.5", {}, 0]) expect(readTriageMatch(bad)).toBeUndefined();
  });

  it("sends Groq a schema without anyOf or null, which its strict check mishandles", () => {
    const schema = JSON.stringify(z.toJSONSchema(triageAgent.schema));
    expect(schema).not.toMatch(/anyOf|"null"/);
  });
});

describe("matches on rules that only state a fact", () => {
  it("ignores them only when the model and the rule's wording agree", () => {
    for (const fact of ["We open Tuesday to Sunday, 10am to 10pm.", "Corkage is $15 per bottle.", "Free parking is available behind the building."]) {
      expect(isInformationOnly(false, fact)).toBe(true);
      expect(isInformationOnly(true, fact)).toBe(false);
    }
  });
  it("never ignores a rule worded as a handover, whatever the model says", () => {
    for (const rule of [...defaultHandoverRules, "Refunds: pass to Mei.", "Let me handle weddings.", "Allergy questions go to the team.", "投诉请转给老板。"])
      expect(isInformationOnly(false, rule), rule).toBe(false);
  });
});
