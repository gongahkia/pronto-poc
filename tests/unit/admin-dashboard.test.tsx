import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ operations: vi.fn(), work: vi.fn() }));
vi.mock("@/lib/operator-console-auth", () => ({
  requireConsoleOperator: async () => ({ name: "Founder" }),
}));
vi.mock("@/lib/operator-console", () => ({
  consoleBusinesses: async () => [],
  consoleOperations: mocks.operations,
  consoleWork: mocks.work,
  consoleConnections: async () => [],
  consoleInference: async () => [],
}));
vi.mock("@/components/auto-refresh", () => ({ AutoRefresh: () => null }));
vi.mock("@/components/admin/admin-tools", () => ({
  AdminTools: () => null,
  OnboardBusinessButton: () => <button>Onboard business</button>,
}));
import AdminPage from "@/app/admin/page";
import AdminLayout from "@/app/admin/layout";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const normal = () => ({
  inbound: [],
  outbound: [],
  staff: [],
  sources: [],
  workerFresh: true,
  heartbeatAt: new Date(),
  stalledInbound: 0,
  unacknowledgedErrors: 0,
  errors: [],
});
describe("lean admin dashboard", () => {
  it("has no attention card or creation/team navigation when healthy", async () => {
    mocks.operations.mockResolvedValue(normal());
    mocks.work.mockResolvedValue([]);
    render(
      await AdminLayout({
        children: await AdminPage({ searchParams: Promise.resolve({}) }),
      }),
    );
    expect(screen.queryByText("Needs attention")).toBeNull();
    const onboard = screen.getByRole("button", { name: "Onboard business" });
    expect(onboard.closest("header")).toBeNull();
    expect(onboard.closest("section")?.querySelector("h2")?.textContent).toBe(
      "Businesses",
    );
    expect(screen.getByRole("button", { name: "Log out" }).textContent).toBe(
      "",
    );
    expect(
      screen.queryByRole("button", { name: "Open command palette" }),
    ).toBeNull();
    for (const text of [
      "Pronto team",
      "Add business",
      "Pilot operations",
      "Worker",
    ])
      expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByText("Instagram")).toBeTruthy();
  });
  it("links an actual failure to its affected business and job", async () => {
    mocks.operations.mockResolvedValue({
      ...normal(),
      outbound: [{ status: "uncertain", count: "1" }],
    });
    mocks.work.mockResolvedValue([
      {
        id: "job-1",
        client_id: "business-1",
        client_name: "Shop",
        kind: "outbound",
        status: "uncertain",
        created_at: new Date(),
        conversation_id: null,
      },
    ]);
    render(await AdminPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Shop" }).getAttribute("href"),
    ).toBe("/admin/businesses/business-1#work-job-1");
    expect(screen.queryByRole("button", { name: "Retry delivery" })).toBeNull();
    expect(screen.getByText(/May already be delivered/)).toBeTruthy();
  });
});
