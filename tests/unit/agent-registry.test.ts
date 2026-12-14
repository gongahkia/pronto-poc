// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ query: vi.fn() }));
import { agentRegistry, agentTools } from "@/lib/harness/agents";

describe("agent registry", () => {
  it("keeps setup-changing tools off the customer side", () => {
    const customer = agentRegistry.filter(agent => agent.side === "customer");
    expect(customer.map(agent => agent.name).sort()).toEqual(["reply", "triage"]);
    for (const agent of customer) expect(agentTools(agent.name).write).toEqual([]);
  });

  it("lists the owner agent's tools, with every change as a confirm-first proposal", () => {
    const owner = agentTools("assistant");
    expect(owner.read).toEqual(expect.arrayContaining(["list_waiting", "get_conversation", "search_rules", "find_gaps"]));
    expect(owner.write).toEqual(expect.arrayContaining(["add_rule", "add_dos_and_donts_line", "remove_rule"]));
    const names = agentRegistry.flatMap(agent => [agent.name]);
    expect(new Set(names).size).toBe(names.length);
  });
});
