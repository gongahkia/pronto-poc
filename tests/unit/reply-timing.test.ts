// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownerQuietResumeMinutes, uncertainBlockMinutes } from "@/lib/channels/reply-timing";

describe("reply pipeline timing configuration", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("defaults both waits to 30 minutes", () => {
    vi.stubEnv("PRONTO_UNCERTAIN_BLOCK_MINUTES", "");
    vi.stubEnv("PRONTO_OWNER_QUIET_RESUME_MINUTES", "");
    expect(uncertainBlockMinutes()).toBe(30);
    expect(ownerQuietResumeMinutes()).toBe(30);
  });
  it("accepts positive whole minutes and rejects unsafe values", () => {
    vi.stubEnv("PRONTO_UNCERTAIN_BLOCK_MINUTES", "5");
    vi.stubEnv("PRONTO_OWNER_QUIET_RESUME_MINUTES", "90");
    expect(uncertainBlockMinutes()).toBe(5);
    expect(ownerQuietResumeMinutes()).toBe(90);
    for (const value of ["0", "-3", "1.5", "abc", "1e3; drop table"]) {
      vi.stubEnv("PRONTO_UNCERTAIN_BLOCK_MINUTES", value);
      expect(uncertainBlockMinutes()).toBe(30);
    }
    vi.stubEnv("PRONTO_OWNER_QUIET_RESUME_MINUTES", "999999");
    expect(ownerQuietResumeMinutes()).toBe(10080);
  });
});
