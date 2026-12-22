import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ selfServeModel: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/self-serve/model", async (original) => ({
  ...(await original<typeof import("@/lib/self-serve/model")>()),
  selfServeModel: mocks.selfServeModel,
}));
import { draftVoiceNotes } from "@/lib/self-serve/voice";

describe("drafting voice notes", () => {
  beforeEach(() => {
    mocks.selfServeModel.mockReset();
    mocks.selfServeModel.mockResolvedValue({ model: "test-model",
      value: { notes: ["Open with \"Oh no Jasmine\" on complaints.", "Use emoji.", "Keep it short."] } });
  });

  it("never sends the guided conversation's customer name to the model", async () => {
    await draftVoiceNotes("tenant", "restaurant", ["Oh no Jasmine, we're so sorry 😢", "Yay!! See you then ✨"]);
    const data = mocks.selfServeModel.mock.calls[0][3] as { samples: string[] };
    expect(data.samples.join(" ")).not.toMatch(/jasmine/i);
    expect(data.samples[0]).toContain("[name]");
  });

  it("removes the name from the notes even if the model writes it", async () => {
    const { notes, model } = await draftVoiceNotes("tenant", "restaurant", ["Hello!"]);
    expect(notes.join(" ")).not.toMatch(/jasmine/i);
    expect(model).toBe("test-model");
  });

  it("drops notes that carry offers or prices from the samples", async () => {
    mocks.selfServeModel.mockResolvedValue({ model: "test-model", value: { notes: [
      "Use exclamation marks and emoji.", "Include a polite apology and compensation when delivering bad news.",
      "Mention the small corkage of $15 per bottle.", "End with a signature phrase like \"on us\".", "Keep it short." ] } });
    const { notes } = await draftVoiceNotes("tenant", "restaurant", ["Yay!!"]);
    expect(notes).toEqual(["Use exclamation marks and emoji.", "Keep it short."]);
  });

  it("drops notes that repeat the drafting limits instead of describing style", async () => {
    mocks.selfServeModel.mockResolvedValue({ model: "test-model", value: { notes: [
      "Never mention pricing or policies; focus on service updates.", "Do not use any fee details in the reply.",
      "Do not use full sentences from the samples.", "Use \"lah\" and \"hor\".", "Do not add emoji, as not seen in samples." ] } });
    const { notes } = await draftVoiceNotes("tenant", "restaurant", ["can can lah"]);
    expect(notes).toEqual(["Use \"lah\" and \"hor\".", "Do not add emoji, as not seen in samples."]);
  });

  it("uses the dental scenario's customer name for dental workspaces", async () => {
    await draftVoiceNotes("tenant", "dental", ["Hi Marcus, sorry to hear that."]);
    const data = mocks.selfServeModel.mock.calls[0][3] as { samples: string[] };
    expect(data.samples[0]).not.toMatch(/marcus/i);
  });
});
