import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const nav = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  pathname: "/admin",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  usePathname: () => nav.pathname,
}));
import {
  AdminTools,
  OnboardBusinessButton,
} from "@/components/admin/admin-tools";
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function () {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function () {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    },
  });
  sessionStorage.clear();
  vi.clearAllMocks();
  nav.pathname = "/admin";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
const id = "ccfc5908-447a-4a97-8f3c-89a023c2636f";
it("searches businesses and navigates with the keyboard", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ businesses: [{ id, name: "Test Shop" }] }),
    ),
  );
  render(<AdminTools />);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  const input = screen.getByRole("combobox", {
    name: "Search commands and businesses",
  });
  fireEvent.change(input, { target: { value: "Test Shop" } });
  await screen.findByRole("option", { name: "Test Shop" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(nav.push).toHaveBeenCalledWith(`/admin/businesses/${id}/settings`);
  expect(screen.queryByRole("dialog", { name: "Admin commands" })).toBeNull();
});
it("suggests nothing until matching text is typed", async () => {
  const fetcher = vi.fn(async () => Response.json({ businesses: [] }));
  vi.stubGlobal("fetch", fetcher);
  render(<AdminTools />);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  const input = screen.getByRole("combobox");
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  fireEvent.change(input, { target: { value: "dash" } });
  expect(screen.getByRole("option", { name: "Dashboard" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "cladue" } });
  await waitFor(() => expect(fetcher).toHaveBeenCalled());
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  expect(screen.queryByText(/No matching/)).toBeNull();
  fireEvent.change(input, { target: { value: "" } });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
});
it("offers settings and limits for the current business", async () => {
  nav.pathname = `/admin/businesses/${id}`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ businesses: [] })),
  );
  render(<AdminTools />);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "allowances" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(nav.push).toHaveBeenCalledWith(`/admin/businesses/${id}/settings`);
});
it("uses one submission and retains its request id after a lost response", async () => {
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(Error("Connection interrupted"))
    .mockResolvedValue(
      Response.json({
        clientId: id,
        url: "http://localhost:3000/invite#token=private-fixture-token",
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  render(
    <>
      <AdminTools />
      <OnboardBusinessButton />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Onboard business" }));
  for (const [label, value] of [
    ["Business name", "Test Shop"],
    ["Owner name", "Owner"],
    ["Owner email", "owner@fixture.invalid"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const button = screen.getByRole("button", {
    name: "Create workspace & invitation",
  });
  fireEvent.submit(button.closest("form")!);
  await screen.findByRole("alert");
  fireEvent.submit(button.closest("form")!);
  await screen.findByText("Workspace ready. Replies are paused.");
  const emailLink = screen.getByRole("link", { name: "Open email draft" });
  const draft = new URL(emailLink.getAttribute("href")!);
  expect(draft.protocol).toBe("mailto:");
  expect(draft.pathname).toBe("owner@fixture.invalid");
  expect(draft.searchParams.get("subject")).toBe("Your Pronto invite for Test Shop");
  expect(draft.searchParams.get("body")).toContain("Hi Owner,");
  fireEvent.click(screen.getByText("Customize email"));
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Your pilot & next steps" } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Thanks for chatting today." } });
  const updatedDraft = new URL(emailLink.getAttribute("href")!);
  expect(updatedDraft.searchParams.get("subject")).toBe("Your pilot & next steps");
  expect(updatedDraft.searchParams.get("body")).toContain("Thanks for chatting today.");
  expect(updatedDraft.searchParams.get("body")).toContain("http://localhost:3000/invite#token=private-fixture-token");
  expect(updatedDraft.searchParams.get("body")).toContain("Keith and Gabriel\r\nAdPronto");
  const first = JSON.parse(fetcher.mock.calls[0][1].body),
    second = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(first.requestId).toBe(second.requestId);
  expect(first).toMatchObject({
    name: "Test Shop",
    ownerEmail: "owner@fixture.invalid",
    dailyCallLimit: 100,
    dailyTokenLimit: 100000,
  });
  expect(sessionStorage.getItem("pronto.admin.onboardingRequest")).toBe(
    first.requestId,
  );
  expect(
    sessionStorage.getItem("pronto.admin.onboardingRequest"),
  ).not.toContain("token");
  fireEvent.click(
    screen.getByRole("button", { name: "Onboard another business" }),
  );
  expect(sessionStorage.getItem("pronto.admin.onboardingRequest")).toBeNull();
});
it("does not open over another support or invitation dialog", async () => {
  vi.stubGlobal("fetch", vi.fn());
  render(<AdminTools />);
  const other = document.createElement("dialog");
  other.setAttribute("open", "");
  document.body.append(other);
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  expect(screen.queryByRole("dialog", { name: "Admin commands" })).toBeNull();
  await waitFor(() => expect(fetch).not.toHaveBeenCalled());
  other.remove();
});
