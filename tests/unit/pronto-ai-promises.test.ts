// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ query: vi.fn(), transaction: vi.fn() }));
import { promisesChange } from "@/lib/pronto-ai/assistant";

describe("spotting a change Pronto AI says is ready to confirm", () => {
  it.each([
    "I suggest adding this rule. Once you confirm, it will be added.",
    "You can confirm it below.",
    "Please confirm this change below.",
    "Press **Confirm** to add it.",
    "You’ll see a confirmation card for this.",
    "After you’ve confirmed, Pronto will use it.",
  ])("yes: %s", text => expect(promisesChange(text)).toBe(true));
  it.each([
    "Would you like me to add that as a rule?",
    "You close at 10pm on Fridays.",
    "I can’t confirm bookings for you.",
    "Two customers are waiting. See the list below.",
  ])("no: %s", text => expect(promisesChange(text)).toBe(false));
});
