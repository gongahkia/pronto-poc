// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query, transaction: vi.fn() }));
import { accountObservingFetch, accountState, assertAccountCapacity, recordAccountLimit, type AccountLimit } from "@/lib/llm/account-limits";
import { withAgentTurn } from "@/lib/agent/turn-budget";
import { processingFailure } from "@/lib/agent/processing-error";
import { ProviderAccountReserveError, type PilotModelPurpose } from "@/lib/private-pilot";
import { classifyFailure } from "@/lib/harness/run";

const model = "openai/gpt-oss-20b";
const row = (change: Partial<AccountLimit> = {}): AccountLimit => ({ provider: "groq", model, limit: 100, remaining: 80,
  observedAt: new Date(), blockedUntil: null, fresh: true, ...change });
const check = (purpose: PilotModelPurpose, change?: Partial<AccountLimit>) => {
  mocks.query.mockResolvedValue({ rows: change ? [row(change)] : [] });
  return withAgentTurn(() => assertAccountCapacity("groq", model), { purpose });
};

describe("the provider account's shared daily limit", () => {
  beforeEach(() => { mocks.query.mockReset().mockResolvedValue({ rows: [] }); });

  it("keeps the last 30% for customer replies", async () => {
    await expect(check("owner_work", { remaining: 31 })).resolves.toBeUndefined();
    const refused = await check("owner_work", { remaining: 30 }).catch(error => error);
    expect(refused).toBeInstanceOf(ProviderAccountReserveError);
    expect(classifyFailure(refused)).toBe("allowance");
    await expect(check("customer_reply", { remaining: 1 })).resolves.toBeUndefined();
  });

  it("stops every business while the account is used up; customer messages wait without losing attempts", async () => {
    const blockedUntil = new Date(Date.now() + 600_000);
    await expect(check("owner_work", { blockedUntil })).rejects.toBeInstanceOf(ProviderAccountReserveError);
    const failure = processingFailure(await check("customer_reply", { blockedUntil }).catch(error => error));
    expect(failure).toMatchObject({ code: "provider_cooldown", retryable: true, deferred: true });
    expect(failure.delaySeconds).toBeGreaterThan(590);
  });

  it("ignores an old figure, since requests free up over 24 hours", async () => {
    await expect(check("owner_work", { remaining: 0, fresh: false })).resolves.toBeUndefined();
    expect(accountState(row({ remaining: 0, fresh: false }))).toBe("ok");
  });

  it("lets calls through when nothing is known or the database can't be read", async () => {
    await expect(check("owner_work")).resolves.toBeUndefined();
    mocks.query.mockRejectedValue(new Error("relation does not exist"));
    await expect(assertAccountCapacity("groq", model)).resolves.toBeUndefined();
    mocks.query.mockClear();
    await assertAccountCapacity("openai", "gpt-fixture");
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("records what the provider reports, on successes and on long refusals", async () => {
    await recordAccountLimit("groq", model, 200, new Headers({ "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "42" }));
    expect(mocks.query.mock.calls[0][1]).toEqual(["groq", model, 100, 42, null]);
    await recordAccountLimit("groq", model, 429, new Headers({ "retry-after": "864" }));
    expect(mocks.query.mock.calls[1][1]).toEqual(["groq", model, null, null, 864]);
    // A short wait is the per-minute limit, not the daily one.
    await recordAccountLimit("groq", model, 429, new Headers({ "retry-after": "7" }));
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it("returns the provider's response even when saving the figure fails", async () => {
    mocks.query.mockRejectedValue(new Error("down"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { headers: { "x-ratelimit-remaining-requests": "5" } })));
    expect(await (await accountObservingFetch("groq", model)("https://groq.fixture.invalid")).text()).toBe("ok");
    vi.unstubAllGlobals();
  });
});
