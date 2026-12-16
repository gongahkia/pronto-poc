import { describe, expect, it } from "vitest";
import { handoverWhy, matchedRule } from "@/lib/escalation-reasons";

describe("handover reasons", () => {
  it("extracts only the owner's matched business rule", () => {
    const detail = "Business rule 2 (Always hand over refund requests (incl. deposits).): asked for a refund): sure";
    expect(matchedRule("selfserve_handover", detail)).toBe("Always hand over refund requests (incl. deposits).");
    expect(handoverWhy("selfserve_handover", detail)).toBe("Matches your business rule: “Always hand over refund requests (incl. deposits).”");
  });
  it("still reads handovers recorded as Do's and Don'ts lines", () => {
    const detail = "Do's and Don'ts line 1 (- Always hand over complaints.): unhappy";
    expect(matchedRule("selfserve_handover", detail)).toBe("Always hand over complaints.");
  });
  it("falls back to the plain reason for other handovers or unexpected detail", () => {
    expect(matchedRule("complaint_or_refund", "Business rule 1 (x): y")).toBeNull();
    expect(handoverWhy("selfserve_handover", "something else")).toBe("Matches one of your business rules");
    expect(handoverWhy("knowledge_conflict", null)).toBe("Business rules conflict");
    expect(handoverWhy(null, null)).toBe("Your team needs to review this enquiry");
  });
});
