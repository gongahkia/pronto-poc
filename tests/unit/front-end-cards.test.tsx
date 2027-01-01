import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/client/setup" }));
import { PilotSetup } from "@/components/pilot-setup";
import { PasswordReset } from "@/components/password-reset";
import { ChatRetentionSetting } from "@/components/chat-retention-setting";
import { ChangeList } from "@/components/pronto-ai/change-list";
import { ActionForm } from "@/components/admin/action-form";
import { ChatRetentionForm } from "@/components/admin/chat-retention-form";
import { INSTAGRAM_CONNECTION_MESSAGES } from "@/lib/channels/instagram-connection-result";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); window.history.replaceState(null, "", "/"); });
const stubFetch = (...responses: Response[]) => {
  const fetcher = vi.fn<typeof fetch>(); responses.forEach(response => fetcher.mockResolvedValueOnce(response));
  vi.stubGlobal("fetch", fetcher); return fetcher;
};
const body = (fetcher: ReturnType<typeof stubFetch>, call = 0) => JSON.parse(String(fetcher.mock.calls[call][1]?.body));

describe("Setup page", () => {
  const channel = { id: "c1", name: "Sample Bistro", status: "draft", username: "samplebistro", state: "connected" };
  const props = { paused: true, prepared: true, metaConfigured: true, stages: [], channels: [channel] };
  const start = () => screen.getByRole("button", { name: "Start customer replies" }) as HTMLButtonElement;
  it.each(["connected", "subscription_check_required"])("lets a %s draft account start replies", state => {
    render(<PilotSetup {...props} channels={[{ ...channel, state }]} />);
    expect(start().disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Approve this connection" })).toBeNull();
  });
  it("keeps start disabled when nothing is connected", () => {
    render(<PilotSetup {...props} channels={[{ ...channel, status: "disabled" }]} />);
    expect(start().disabled).toBe(true);
  });
  it("shows why a connected account isn't on, not a success", () => {
    render(<PilotSetup {...props} connectionResult="connected" connectionReason="rules_not_ready" />);
    expect(screen.getByRole("alert").textContent).toBe(INSTAGRAM_CONNECTION_MESSAGES.rules_not_ready);
    expect(screen.queryByRole("status")).toBeNull();
  });
  it.each(["<b>made up</b>", "constructor"])("ignores the unknown reason %s", reason => {
    render(<PilotSetup {...props} connectionResult="failed" connectionReason={reason} />);
    expect(screen.getByRole("alert").textContent).toBe("Instagram wasn't connected. Press Connect Instagram to try again.");
  });
  it("shows the message when a subscription check doesn't switch the account on", async () => {
    stubFetch(Response.json({ ok: true, activated: false, reason: "not_ready", message: INSTAGRAM_CONNECTION_MESSAGES.not_ready }));
    render(<PilotSetup {...props} channels={[{ ...channel, state: "subscription_check_required" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Check message subscription" }));
    expect((await screen.findByRole("alert")).textContent).toBe(INSTAGRAM_CONNECTION_MESSAGES.not_ready);
    expect(screen.queryByText("Saved.")).toBeNull();
  });
  it("links to Business rules when replies need a rule first", async () => {
    stubFetch(Response.json({ error: "Add at least one business rule, such as your opening hours, before starting replies." }, { status: 409 }));
    render(<PilotSetup {...props} />);
    fireEvent.click(start());
    expect((await screen.findByRole("link", { name: "Open Business rules" })).getAttribute("href")).toBe("/client/rules");
  });
});

describe("password reset", () => {
  it("sends the token only in the request and goes to sign-in", async () => {
    const token = "x".repeat(43), fetcher = stubFetch(Response.json({ ok: true, next: "/login" }));
    window.history.replaceState(null, "", "/reset-password#token=" + token);
    render(<StrictMode><PasswordReset /></StrictMode>);
    expect(window.location.href).not.toContain(token);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@fixture.invalid" } });
    fireEvent.change(screen.getByLabelText(/New password/), { target: { value: "fixture-private-password" } });
    fireEvent.submit(screen.getByRole("button", { name: "Set new password" }).closest("form")!);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login?next=/client/home&reset=done"));
    expect(fetcher.mock.calls[0][0]).toBe("/api/auth/password-reset");
    expect(body(fetcher)).toEqual({ token, email: "owner@fixture.invalid", password: "fixture-private-password" });
  });
  it("asks for a new link when there is no token", () => {
    render(<PasswordReset />);
    expect(screen.getByRole("alert").textContent).toContain("Ask your Pronto contact");
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("labels the admin's one-time link as a reset link", async () => {
    stubFetch(Response.json({ url: "https://pronto.invalid/reset-password#token=t", expiresAt: "2027-01-02T00:00:00Z" }));
    render(<ActionForm endpoint="/api/operator/password-resets" json label="Create reset link" linkName="reset link" linkNote="Copy it now." />);
    fireEvent.submit(screen.getByRole("button").closest("form")!);
    expect(await screen.findByRole("button", { name: "Copy reset link" })).toBeTruthy();
    expect(screen.getByText("Copy it now.")).toBeTruthy();
    expect(screen.queryByText(/invitation/i)).toBeNull();
  });
});

describe("chat retention", () => {
  const initial = { active: true, days: 180, usesDefault: true, defaultDays: 180, minDays: 30, maxDays: 730, lockedByPronto: false };
  it("warns about deletion before saving, then saves", async () => {
    const fetcher = stubFetch(Response.json({ ...initial, days: 90, usesDefault: false }));
    render(<ChatRetentionSetting initial={initial} />);
    fireEvent.change(screen.getByLabelText(/Days to keep chats/), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/more than 90 days will be permanently deleted, starting 24 hours/);
    expect(fetcher).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("alertdialog").hasAttribute("open")).toBe(true));
    fireEvent.click(screen.getByRole("alertdialog").querySelectorAll("button")[1]);
    await screen.findByText("Saved.");
    expect(fetcher.mock.calls[0][1]?.method).toBe("PATCH"); expect(body(fetcher)).toEqual({ days: 90 });
    expect(screen.getByRole("button", { name: /default \(180 days\)/ })).toBeTruthy();
  });
  it("is read-only when Pronto locked it", () => {
    render(<ChatRetentionSetting initial={{ ...initial, lockedByPronto: true }} />);
    expect(screen.getByText(/Contact us to change it/)).toBeTruthy();
    expect(screen.queryByLabelText(/Days to keep chats/)).toBeNull();
  });
  it("doesn't promise deletion while it is switched off", () => {
    render(<ChatRetentionSetting initial={{ ...initial, active: false, defaultDays: null, days: null }} />);
    expect(screen.getByText(/chats aren’t being deleted/)).toBeTruthy();
    expect(screen.queryByText(/are deleted after/)).toBeNull();
  });
  it("lets an operator lock it without a deletion warning when the period stays the same", async () => {
    const fetcher = stubFetch(Response.json({ ...initial, lockedByPronto: true }));
    render(<ChatRetentionForm clientId="client-1" initial={initial} />);
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByLabelText(/Lock it/)); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(body(fetcher)).toEqual({ clientId: "client-1", days: null, locked: true });
  });
  it("warns an operator before changing the period", async () => {
    const fetcher = stubFetch(Response.json({ ...initial, days: 60, usesDefault: false }));
    render(<ChatRetentionForm clientId="client-1" initial={initial} />);
    fireEvent.change(screen.getByLabelText(/Days to keep chats/), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alertdialog").hasAttribute("open")).toBe(true));
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("alertdialog").querySelectorAll("button")[1]);
    await screen.findByText("Saved.");
    expect(body(fetcher)).toEqual({ clientId: "client-1", days: 60, locked: false });
  });
});

describe("Pronto AI changes", () => {
  const change = { id: "a1", summary: "Added a rule: no pets", at: "2027-01-01T04:00:00Z", by: "Sam", undo: { summary: "Remove the rule: no pets" }, undoneAt: null };
  it("undoes a change only after the owner confirms", async () => {
    const fetcher = stubFetch(Response.json({ changes: [change] }), Response.json({ ok: true, message: "Rule removed." }),
      Response.json({ changes: [{ ...change, undo: null, undoneAt: "2027-01-01T05:00:00Z" }] }));
    const onUndone = vi.fn(async () => {});
    render(<ChangeList onUndone={onUndone} />);
    fireEvent.click(await screen.findByRole("button", { name: "Undo: Added a rule: no pets" }));
    expect(screen.getByText("Remove the rule: no pets")).toBeTruthy(); expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Rule removed.");
    expect(fetcher.mock.calls[1][0]).toBe("/api/pronto-ai/changes/a1/undo");
    await screen.findByText(/undone/); expect(onUndone).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });
  it("shows the error when changes can't be loaded", async () => {
    stubFetch(Response.json({ error: "Try again." }, { status: 503 }));
    render(<ChangeList onUndone={async () => {}} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Try again.");
  });
});
