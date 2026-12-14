import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelfServeFrame } from "@/components/self-serve/frame";
import { query } from "@/lib/db";
import { pilotSettings } from "@/lib/private-pilot";

vi.mock("next/navigation", () => ({ usePathname: () => "/client/home" }));
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ clientId: "business", role: "client" }),
}));
vi.mock("@/lib/db", () => ({ query: vi.fn() }));
vi.mock("@/lib/private-pilot", () => ({ pilotSettings: vi.fn() }));
vi.mock("@/lib/staff-permissions", () => ({
  hasStaffCapability: async () => true,
  canViewBusinessConversation: async () => true,
}));
vi.mock("@/lib/self-serve/settings", () => ({ selfServeUIEnabled: () => true }));
vi.mock("@/lib/self-serve/store", () => ({
  snapshot: async () => ({ settings: null, sources: [], rules: [], conflicts: [], jobs: [] }),
}));

describe("workspace setup link", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(pilotSettings).mockResolvedValue({
      client_id: "business", paused: true, version: "1", response_provider: "groq",
      response_model: "test-model", daily_call_limit: 10, daily_token_limit: "1000",
      owner_chat_first: true, owner_chat_until: null,
    });
  });
  afterEach(cleanup);

  it.each([
    { status: "draft", started: false, show: true },
    { status: "draft", started: true, show: false },
    { status: "live", started: false, show: false },
  ])("shows setup=$show for a $status workspace with started=$started", async ({ status, started, show }) => {
    vi.mocked(query).mockImplementation(async (sql) => {
      const rows = sql.includes("from clients") ? [{ name: "Shop", status }] : [{ started }];
      return { rows, command: "SELECT", rowCount: 1, oid: 0, fields: [] };
    });
    render(await SelfServeFrame({ children: <p>Workspace content</p> }));
    const setup = screen.queryByRole("link", { name: "Set up Pronto" });
    if (show) expect(setup?.getAttribute("href")).toBe("/client/setup");
    else expect(setup).toBeNull();
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/client/settings");
    expect(screen.queryByText("Need a hand?")).toBeNull();
  });
});
