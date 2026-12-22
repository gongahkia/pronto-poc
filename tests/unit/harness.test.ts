// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
const mocks = vi.hoisted(() => ({ query: vi.fn(), structured: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
vi.mock("@/lib/llm/structured-insights", async (original) => ({
  ...(await original<typeof import("@/lib/llm/structured-insights")>()),
  generateStructuredInsights: mocks.structured,
}));
import { runAgent, confirmProposal } from "@/lib/harness/run";
import type { Agent, ReadTool, WriteTool } from "@/lib/harness/types";
import { turnBudgetSnapshot } from "@/lib/agent/turn-budget";
import { normalizeProviderError } from "@/lib/llm/errors";

const clientId = "6f1d8a52-6f0b-4c43-9a8e-3d1f0d6b7c11";
const user = { userId: "u", clientId, role: "client" as const, name: "Owner", email: "owner@fixture.invalid" };
let provider = "openai";
let budgetSeen: ReturnType<typeof turnBudgetSnapshot>;
const lookup: ReadTool<{ topic: string }> = {
  name: "lookup", kind: "read", description: "Look a topic up.", parameters: z.object({ topic: z.string() }),
  permission: async () => true,
  run: async (ctx, args) => { budgetSeen = turnBudgetSnapshot(); return { clientId: ctx.clientId, topic: args.topic, answer: "42" }; },
};
const applied = vi.fn(async () => "Done.");
const change: WriteTool<{ value: number }> = {
  name: "change", kind: "write", description: "Change a value.", parameters: z.object({ value: z.number() }),
  permission: async ctx => ctx.user?.userId === "u", describe: async (_ctx, args) => `Set the value to ${args.value}.`, apply: applied,
};
const agent: Agent = {
  name: "fixture", purpose: "fixture_agent", promptVersion: "v1", instructions: "Be brief.", tools: [lookup, change],
  budget: { maxSteps: 3, maxToolCalls: 1, maxTokens: 30000, maxOutputTokens: 500, timeoutMs: 10000 },
  retryMalformed: 1, allowance: "owner_work", auditAction: "fixture.action_confirmed",
};

const completion = (message: Record<string, unknown>, finish = "stop") => new Response(JSON.stringify({
  id: "resp-1", object: "chat.completion", created: 0, model: "gpt-fixture",
  choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: null, ...message } }],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
}), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.resetAllMocks();
  provider = "openai";
  vi.stubEnv("OPENAI_API_KEY", "fixture-key-never-used-live");
  vi.stubEnv("OPENAI_BASE_URL", "https://llm.fixture.invalid/v1/");
  mocks.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes("select response_provider") ? [{ response_provider: provider, response_model: "gpt-fixture" }] : [],
  }));
});

describe("agent harness", () => {
  it("runs native tool calls over the chat API, scoped to the tenant, and meters every call", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1
        ? completion({ tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{\"topic\":\"hours\"}" } }] }, "tool_calls")
        : completion({ content: "It is 42." });
    }));
    const result = await runAgent(agent, { clientId, user }, [{ role: "user", content: "What is it?" }]);
    expect(result).toMatchObject({ status: "ok", text: "It is 42.", proposal: null, steps: 2, calls: 2,
      tools: [{ tool: "lookup", kind: "read", outcome: "ok" }] });
    expect(bodies[0]).toMatchObject({ model: "gpt-fixture", tool_choice: "auto",
      tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }, { type: "function", function: { name: "change" } }] });
    expect(bodies[1].messages).toEqual(expect.arrayContaining([
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{\"topic\":\"hours\"}" } }] },
      { role: "tool", tool_call_id: "c1", content: JSON.stringify({ clientId, topic: "hours", answer: "42" }) },
    ]));
    expect(budgetSeen).toMatchObject({ calls: 1, maxCalls: 4, steps: [{ stage: "fixture", actualTokens: 120 }] });
    const usage = mocks.query.mock.calls.filter(([sql]) => sql.includes("insert into agent_usage_events"));
    expect(usage).toHaveLength(2);
    expect(usage[0][1][10]).toMatchObject({ purpose: "fixture_agent", promptVersion: "v1", usageSource: "provider", transport: "tools" });
  });

  it("retries one malformed tool call, then turns a write into a proposal that only confirmation applies", async () => {
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      call++;
      // Neither text nor a tool call: a malformed answer, retried once.
      if (call === 1) return completion({ content: "" });
      return completion({ content: "I suggest 7; confirm below.",
        tool_calls: [{ id: "c2", type: "function", function: { name: "change", arguments: "{\"value\":7}" } }] }, "tool_calls");
    }));
    const result = await runAgent(agent, { clientId, user }, [{ role: "user", content: "Set it to 7" }]);
    expect(result).toMatchObject({ status: "ok", text: "I suggest 7; confirm below.", calls: 2,
      proposal: { tool: "change", args: { value: 7 }, summary: "Set the value to 7." } });
    expect(applied).not.toHaveBeenCalled();
    await expect(confirmProposal(agent, { clientId, user: { ...user, userId: "someone-else" } }, "change", { value: 7 }))
      .rejects.toThrow(/permission/);
    await expect(confirmProposal(agent, { clientId, user }, "lookup", { topic: "x" })).rejects.toThrow(/not available/);
    expect(await confirmProposal(agent, { clientId, user }, "change", { value: 7 })).toBe("Done.");
    expect(mocks.query.mock.calls.some(([sql, params]) => sql.includes("audit_logs") && params.includes("fixture.action_confirmed"))).toBe(true);
  });

  describe("a change promised without a proposal", () => {
    const guarded: Agent = { ...agent, promiseGuard: { promises: text => /confirm/i.test(text), fallback: "Nothing to confirm." } };
    const run = (a: Agent = guarded) => runAgent(a, { clientId, user }, [{ role: "user", content: "Set it to 7" }]);
    const answers = (...replies: Response[]) => {
      const bodies: { messages: { role: string }[]; tools?: { function: { name: string } }[]; tool_choice?: string }[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return replies[bodies.length - 1];
      }));
      return bodies;
    };
    const promise = () => completion({ content: "Once you confirm, it will be 7." });
    const call = () => completion({ tool_calls: [{ id: "c9", type: "function", function: { name: "change", arguments: "{\"value\":7}" } }] }, "tool_calls");

    it("asks once more with only write tools, and returns the real proposal", async () => {
      const bodies = answers(promise(), call(), completion({ content: "Confirm below." }));
      expect(await run()).toMatchObject({ status: "ok", text: "Confirm below.", proposal: { tool: "change", args: { value: 7 } } });
      expect(bodies[1].tools?.map(tool => tool.function.name)).toEqual(["change"]);
      expect(bodies[1].tool_choice).toBe("auto");
      expect(bodies[1].messages.at(-1)?.role).toBe("system");
      expect(applied).not.toHaveBeenCalled();
    });

    it("still allows the tool when the retry is the last step", async () => {
      const bodies = answers(promise(), call());
      expect(await run({ ...guarded, budget: { ...agent.budget, maxSteps: 2 } }))
        .toMatchObject({ status: "ok", proposal: { tool: "change" } });
      expect(bodies).toHaveLength(2);
    });

    it("says nothing was set up when the model promises again", async () => {
      const bodies = answers(promise(), promise());
      expect(await run()).toMatchObject({ status: "ok", text: "Nothing to confirm.", proposal: null });
      expect(bodies).toHaveLength(2);
    });

    it("accepts a corrected answer that promises nothing", async () => {
      answers(promise(), completion({ content: "Which value would you like?" }));
      expect(await run()).toMatchObject({ status: "ok", text: "Which value would you like?", proposal: null });
    });

    it("makes no extra call for ordinary answers", async () => {
      const bodies = answers(completion({ content: "It is 42." }));
      expect(await run()).toMatchObject({ text: "It is 42.", calls: 1 });
      expect(bodies).toHaveLength(1);
    });
  });

  it("treats Groq's rejected tool call as a malformed, retryable response", () => {
    expect(normalizeProviderError("groq", { status: 400, error: { code: "tool_use_failed" } }).code).toBe("malformed_response");
    expect(normalizeProviderError("openai", { status: 400, error: { code: "tool_use_failed" } }).code).toBe("invalid_response");
  });

  it("classifies rate limits as busy and refuses a user from another business", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "slow down" } }),
      { status: 429, headers: { "content-type": "application/json", "retry-after": "7" } })));
    expect(await runAgent(agent, { clientId, user }, [{ role: "user", content: "hi" }])).toMatchObject({ status: "busy", calls: 1 });
    await expect(runAgent(agent, { clientId, user: { ...user, clientId: "other" } }, [{ role: "user", content: "hi" }]))
      .rejects.toThrow(/cannot act/);
  });

  it("refuses a run with setup tools when no signed-in owner is acting (customer side)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(runAgent(agent, { clientId }, [{ role: "user", content: "add a rule" }])).rejects.toThrow(/needs a signed-in owner/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits in line on a rate limit when the agent allows it, then answers", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      vi.stubGlobal("fetch", vi.fn(async () => (n++ === 0
        ? new Response(JSON.stringify({ error: { message: "slow down" } }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": "3" } })
        : completion({ content: "Here you go." }))));
      const run = runAgent({ ...agent, rateLimitWaitMs: 5000 }, { clientId, user }, [{ role: "user", content: "hi" }]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await run).toMatchObject({ status: "ok", text: "Here you go.", calls: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to a flat structured step for providers without native tools", async () => {
    provider = "anthropic";
    mocks.structured
      .mockResolvedValueOnce({ value: { content: "", tool: "lookup", tool_arguments: "{\"topic\":\"menu\"}" }, responseId: "s1", actualModel: "gpt-fixture" })
      .mockImplementationOnce(async (input: { data: string; schema: { properties: { tool: { enum: string[] } } } }) => {
        expect(input.schema.properties.tool.enum).toEqual(["none", "lookup", "change"]);
        expect(JSON.parse(input.data).at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("menu") });
        return { value: { content: "The menu answer is 42.", tool: "none", tool_arguments: "{}" }, responseId: "s2", actualModel: "gpt-fixture" };
      });
    const result = await runAgent(agent, { clientId, user }, [{ role: "user", content: "menu?" }]);
    expect(result).toMatchObject({ status: "ok", text: "The menu answer is 42.", tools: [{ tool: "lookup", outcome: "ok" }] });
  });
});
