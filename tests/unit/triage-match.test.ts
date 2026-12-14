import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readTriageMatch, triageAgent } from "@/lib/self-serve/triage-agent";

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
