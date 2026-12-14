import { describe, expect, it } from "vitest";
import { handoverWhy, matchedDosAndDontsLine } from "@/lib/escalation-reasons";

describe("handover reasons", () => {
  it("extracts only the owner's matched Do's and Don'ts line", () => {
    const detail = "Do's and Don'ts line 2 (- Always hand over refund requests (incl. deposits).): asked for a refund): sure";
    expect(matchedDosAndDontsLine("selfserve_handover", detail)).toBe("Always hand over refund requests (incl. deposits).");
    expect(handoverWhy("selfserve_handover", detail)).toBe("Matches your Do’s and Don’ts: “Always hand over refund requests (incl. deposits).”");
  });
  it("falls back to the plain reason for other handovers or unexpected detail", () => {
    expect(matchedDosAndDontsLine("complaint_or_refund", "Do's and Don'ts line 1 (x): y")).toBeNull();
    expect(handoverWhy("selfserve_handover", "something else")).toBe("Matches your Do’s and Don’ts");
    expect(handoverWhy("knowledge_conflict", null)).toBe("Business rules conflict");
    expect(handoverWhy(null, null)).toBe("Your team needs to review this enquiry");
  });
});
