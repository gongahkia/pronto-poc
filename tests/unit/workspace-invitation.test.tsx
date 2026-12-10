import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceInvitation } from "@/components/workspace-invitation";
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
afterEach(() => { vi.unstubAllGlobals(); navigation.push.mockReset(); navigation.replace.mockReset(); });
it("keeps the invitation secret through Strict Mode effect replay and removes it from the address bar", async () => {
  const token = "x".repeat(43);
  window.history.replaceState(null, "", "/invite#token=" + token);
  const request = vi.fn<typeof fetch>(async () => Response.json({ ok: true })); vi.stubGlobal("fetch", request);
  render(<StrictMode><WorkspaceInvitation /></StrictMode>);
  expect(window.location.hash).toBe("");
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@fixture.invalid" } });
  fireEvent.change(screen.getByLabelText(/Password/), { target: { value: "fixture-private-password" } });
  fireEvent.submit(screen.getByRole("button", { name: "Join workspace" }).closest("form")!);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/client/setup?welcome=1"));
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ token, email: "owner@fixture.invalid" });
});
