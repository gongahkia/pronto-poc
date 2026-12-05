import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AccessPage from "@/app/access/page";

const { requireUser } = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`Redirect to ${path}`); } }));

beforeEach(() => {
  vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1");
  vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
  vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
  requireUser.mockResolvedValue({ role: "operator", email: "operator@example.test" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const openAccess = (reason?: string) => AccessPage({ searchParams: Promise.resolve({ reason }) });

describe("client app account switch", () => {
  it("lets a pilot operator choose to switch to a business account", async () => {
    render(await openAccess("business-role"));
    expect(screen.getByRole("heading", { name: "Client app" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to Admin" }).getAttribute("href")).toBe("/admin");
    const form = screen.getByRole("button", { name: "Sign out and switch account" }).closest("form")!;
    expect(form.getAttribute("action")).toBe("/api/auth/logout");
    expect(form.method).toBe("post");
    expect(new FormData(form).get("next")).toBe("/client");
  });

  it("still directs pilot operators to Admin for generic account access", async () => {
    await expect(openAccess()).rejects.toThrow("Redirect to /admin");
  });

  it("keeps the existing business permissions message for a merchant account", async () => {
    requireUser.mockResolvedValue({ role: "client", email: "merchant@example.test" });
    render(await openAccess("permission"));
    expect(screen.getByText(/does not have permission/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Client app" })).toBeNull();
  });
});
