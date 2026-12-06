import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PilotSetup } from "@/components/pilot-setup";
import { WorkspaceInvitation } from "@/components/workspace-invitation";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

it("shows the owner guide after accepting an invitation", async () => {
  window.history.replaceState(null, "", "/invite#token=fixture-owner-token");
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetcher);
  render(<WorkspaceInvitation />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@fixture.invalid" } });
  fireEvent.change(screen.getByLabelText(/Password/), { target: { value: "fixture-password" } });
  fireEvent.submit(screen.getByRole("button", { name: "Join workspace" }).closest("form")!);
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/client/setup?welcome=1"));
  expect(window.location.hash).toBe("");
});

it("lets the owner continue from the welcome guide to normal setup", () => {
  const props = { paused: true, prepared: true, metaConfigured: true, channels: [], stages: [] };
  const { rerender } = render(<PilotSetup {...props} showWelcome />);
  expect(screen.getByRole("heading", { name: "Welcome to Pronto" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Continue setup" }).getAttribute("href")).toBe("/client/setup#instagram-connection");
  expect(screen.getByRole("heading", { name: "Your Instagram connection" }).closest("section")?.id).toBe("instagram-connection");
  rerender(<PilotSetup {...props} />);
  expect(screen.queryByRole("heading", { name: "Welcome to Pronto" })).toBeNull();
});

it("shows the connected account photo and offers reauthorisation after expiry", () => {
  const channel = { id: "fixture", name: "Business", status: "active", username: "business", state: "connected", revision: "1", approved: true,
    photoUrl: "https://scontent.cdninstagram.com/business.jpg" };
  const props = { paused: false, prepared: true, metaConfigured: true, channels: [channel], stages: [] };
  const { rerender, container } = render(<PilotSetup {...props} />);
  expect(container.querySelector("img")?.getAttribute("src")).toBe(channel.photoUrl);
  expect(screen.getByRole("button", { name: "Disconnect Instagram" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reconnect Instagram" })).toBeNull();

  rerender(<PilotSetup {...props} channels={[{ ...channel, status: "disabled", state: "expired", photoUrl: undefined }]} />);
  expect(screen.getByRole("button", { name: "Reconnect Instagram" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Disconnect Instagram" })).toBeNull();
});
