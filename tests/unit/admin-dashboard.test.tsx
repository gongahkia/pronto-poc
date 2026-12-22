import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  assertConsoleOperator: () => undefined,
}));
vi.mock("@/lib/readiness", () => ({
  runReadinessChecks: async () => [{ name: "Database", status: "pass", detail: "Database is reachable." }],
}));
vi.mock("@/lib/db", () => ({
  query: async () => ({ rows: [] }),
  getPool: () => ({ query: async () => ({ rows: [] }) }),
}));
vi.mock("@/components/auto-refresh", () => ({ AutoRefresh: () => null }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/components/admin/admin-tools", () => ({
  AdminTools: () => null,
  OnboardBusinessButton: () => <button>Onboard business</button>,
}));
import AdminPage from "@/app/admin/page";
import AdminLayout from "@/app/admin/layout";
import { EnvironmentStatusDialog } from "@/components/admin/environment-status";
import { ServiceLog } from "@/components/admin/service-log";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
  it("warns when the shared AI requests run low", async () => {
    mocks.operations.mockResolvedValue({ ...normal(), aiAccounts: [{ provider: "groq", model: "fixture", limit: 100, remaining: 20,
      observedAt: new Date(), blockedUntil: null, fresh: true, state: "low", keptForCustomers: 30 }] });
    mocks.work.mockResolvedValue([]);
    render(await AdminPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("AI requests running low")).toBeTruthy();
    expect(screen.getByText(/20 of 100/)).toBeTruthy();
  });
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
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Instagram")).toBeTruthy();
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByText("1 checks passing")).toBeTruthy();
    const services = screen.getByRole("heading", { name: "Services" }).closest("section")!;
    expect(within(services).getByRole("button", { name: "Logs" })).toBeTruthy();
    expect(within(services).getByRole("button", { name: "Environments" })).toBeTruthy();
    expect(within(services).queryByText("Saved AI and Instagram observations; no live provider probes.")).toBeNull();
  });
  it("checks both environments on open and refresh and keeps deploy status separate from runtime", async () => {
    vi.useFakeTimers();
    let productionOrigin: string | null = null;
    const fetcher = vi.fn(async () => Response.json({
      checkedAt: "2026-12-05T00:00:00.000Z",
      environments: [
        { environment: "staging", origin: "https://stage.example.com", runtime: { state: "checked", application: "Responding", database: "Connected", processing: "Setup mode", revision: "a".repeat(40) }, deployment: { state: "checked", label: "Build failed", warning: true, revision: "b".repeat(40), createdAt: "2026-12-05T00:00:00.000Z" } },
        { environment: "production", origin: productionOrigin, runtime: { state: productionOrigin ? "no_response" : "no_origin" }, deployment: { state: "not_configured" } },
      ],
    }));
    vi.stubGlobal("fetch", fetcher);
    const { container } = render(<EnvironmentStatusDialog />);
    const dialog = container.querySelector("dialog")!;
    dialog.showModal = () => dialog.setAttribute("open", "");
    expect(fetcher).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Environments" })));
    expect(screen.getByRole("heading", { name: "Preprod" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Production" })).toBeTruthy();
    for (const text of ["Responding", "Setup mode", "Build failed", "No app URL configured"])
      expect(screen.getByText(text)).toBeTruthy();
    for (const text of ["Responding", "Connected"])
      expect(screen.getByText(text).classList.contains("text-success")).toBe(true);
    expect(screen.getByText("Setup mode").classList.contains("text-success")).toBe(false);
    expect(screen.getByText("Build failed").classList.contains("text-warning")).toBe(true);
    const preprod = within(screen.getByRole("heading", { name: "Preprod" }).closest("section")!);
    expect(preprod.getByRole("link", { name: "Admin" }).getAttribute("href")).toBe("https://stage.example.com/admin");
    expect(preprod.getByRole("link", { name: "Client app" }).getAttribute("href")).toBe("https://stage.example.com/client");
    const production = within(screen.getByRole("heading", { name: "Production" }).closest("section")!);
    expect(production.queryByRole("link")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(fetcher).toHaveBeenCalledTimes(1);
    productionOrigin = "https://prod.example.com";
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh" })));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(production.getByRole("link", { name: "Admin" }).getAttribute("href")).toBe(`${productionOrigin}/admin`);
    expect(production.getByRole("link", { name: "Client app" }).getAttribute("href")).toBe(`${productionOrigin}/client`);
  });
  it("shows the worker as disabled during staging setup and warns during normal processing", async () => {
    mocks.operations.mockResolvedValue({ ...normal(), workerFresh: false, heartbeatAt: null });
    mocks.work.mockResolvedValue([]);
    vi.stubEnv("PRONTO_ENVIRONMENT", "staging");
    vi.stubEnv("PRONTO_PILOT_STAGING_SETUP", "1");
    const dashboard = render(await AdminPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Disabled for staging")).toBeTruthy();
    expect(screen.queryByText("Needs attention")).toBeNull();

    vi.stubEnv("PRONTO_PILOT_STAGING_SETUP", "0");
    dashboard.rerender(await AdminPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Worker not responding")).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
  });
  it("refreshes the service log only while it is open", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => Response.json({
      entries: [{ id: "event", client_id: null, event: "outbound.sent", source: "outbound", level: "info", occurred_at: "2026-12-05T00:00:00.000Z" }],
    }));
    vi.stubGlobal("fetch", fetcher);
    const { container } = render(<ServiceLog />);
    const dialog = container.querySelector("dialog")!;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };
    expect(fetcher).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Logs" })));
    expect(screen.getByText("outbound.sent")).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(fetcher).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Close service log" }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([true, false])("makes every service log entry copyable when clipboard permission is %s", async (allowed) => {
    const entries = [
      { id: "delivery", client_id: "business", event: "outbound.sent", source: "outbound", level: "info", occurred_at: "2026-12-05T00:00:00.000Z" },
      { id: "error", client_id: null, event: "outbox.flush_failed", source: "outbound", level: "error", occurred_at: "2026-12-04T23:59:59.000Z" },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ entries })));
    const writeText = allowed ? vi.fn().mockResolvedValue(undefined) : vi.fn().mockRejectedValue(new Error("Denied"));
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const { container } = render(<ServiceLog />);
      const dialog = container.querySelector("dialog")!;
      dialog.showModal = () => dialog.setAttribute("open", "");
      fireEvent.click(screen.getByRole("button", { name: "Logs" }));
      const copy = screen.getByRole("button", { name: "Copy logs" });
      expect(copy).toHaveProperty("disabled", true);
      await screen.findByText("outbound.sent");
      fireEvent.click(copy);
      const text = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
      expect(writeText).toHaveBeenCalledWith(text);
      if (allowed) {
        expect(await screen.findByText("Copied 2 log entries.")).toBeTruthy();
      } else {
        expect(await screen.findByRole("textbox", { name: "Log text to copy" })).toHaveProperty("value", text);
      }
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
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
    // Reconciliation records what the operator saw; neither control resends.
    expect(screen.getByRole("button", { name: "Mark arrived" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark not delivered" })).toBeTruthy();
  });
});
