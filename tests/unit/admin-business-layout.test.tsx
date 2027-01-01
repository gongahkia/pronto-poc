import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/chat-retention", () => ({
  getChatRetention: async () => ({ active: true, days: 180, usesDefault: true, defaultDays: 180, minDays: 30, maxDays: 730, lockedByPronto: false }),
}));
vi.mock("@/lib/operator-console-auth", () => ({
  requireConsoleOperator: async () => ({ role: "operator" }),
}));
vi.mock("@/lib/operator-console", () => ({
  consoleWork: async () => [],
  consoleBusiness: async () => ({
    business: { name: "Shop", slug: "shop", status: "pilot" },
    settings: {
      paused: false,
      daily_call_limit: 100,
      daily_token_limit: 10000,
    },
    reservation: { calls: 2, reserved_tokens: "100" },
    usage: {
      month: "2026-11",
      deliveredReplies: 1,
      providerInputTokens: 30,
      providerOutputTokens: 20,
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
      models: [],
      breakdown: [],
    },
    channels: [],
    conversations: [],
    audit: [],
    staff: [],
    invitations: [],
  }),
}));
vi.mock("@/components/admin/channel-diagnostics", () => ({
  ChannelDiagnostics: () => <h2>Connections</h2>,
}));
vi.mock("@/components/auto-refresh", () => ({ AutoRefresh: () => null }));
vi.mock("@/components/admin/action-form", () => ({
  ActionForm: ({
    label,
    children,
  }: {
    label: string;
    children: React.ReactNode;
  }) => (
    <form>
      {children}
      <button>{label}</button>
    </form>
  ),
  Field: () => null,
}));
import BusinessPage from "@/app/admin/businesses/[clientId]/page";
import SettingsPage from "@/app/admin/businesses/[clientId]/settings/page";
import { AuditLog } from "@/components/admin/audit-log";
afterEach(cleanup);
const params = Promise.resolve({
  clientId: "ccfc5908-447a-4a97-8f3c-89a023c2636f",
});
describe("business overview and settings", () => {
  it("keeps diagnostics and usage on the overview, with management in settings", async () => {
    render(await BusinessPage({ params }));
    expect(
      screen.getByRole("link", { name: "Settings" }).getAttribute("href"),
    ).toContain("/settings");
    expect(screen.getByText("Connections")).toBeTruthy();
    expect(screen.getByText("Calls today (UTC)")).toBeTruthy();
    for (const text of [
      "Reply controls",
      "Owner invitations",
      "Staff permissions",
      "Business onboarding",
      "Record activation evidence",
    ])
      expect(screen.queryByText(text)).toBeNull();
    cleanup();
    render(await SettingsPage({ params }));
    for (const text of [
      "Reply controls",
      "Owner invitations",
      "Staff permissions",
      "How long to keep chats",
    ])
      expect(screen.getByText(text)).toBeTruthy();
  });
  it("filters audit activity by actor and action", () => {
    render(
      <AuditLog
        events={[
          {
            id: "a",
            action: "pilot.paused",
            actor_name: "Gabe",
            target_type: "business",
            created_at: "2026-11-29T00:00:00Z",
          },
          {
            id: "b",
            action: "channel.activated",
            actor_name: "Keith",
            target_type: "channel",
            created_at: "2026-11-29T00:00:00Z",
          },
        ]}
      />,
    );
    fireEvent.change(screen.getByLabelText("Search audit log"), {
      target: { value: "Keith" },
    });
    expect(screen.getByText("1 of 2 recent events")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter audit action"), {
      target: { value: "pilot.paused" },
    });
    expect(screen.getByText("No matching activity.")).toBeTruthy();
  });
});
