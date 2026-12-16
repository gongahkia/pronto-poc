import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/client/home" }));
vi.mock("@/components/self-serve/workspace", () => ({ useWorkspace: () => ({ refresh: vi.fn() }) }));
import { ProntoAiWidget } from "@/components/pronto-ai/pronto-ai-widget";
// jsdom has no scrolling.
Element.prototype.scrollTo = () => {};

// The chat bubble shows what Pronto AI raises by itself (handovers, gaps).
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("Pronto AI notices in the chat bubble", () => {
  it("shows an unread count, posts notices into the chat when opened, and marks them read", async () => {
    const until = "2026-12-16T04:00:00.000Z";
    const calls: { method: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("/api/pronto-ai/notices");
      calls.push({ method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      if (init?.method === "POST") return new Response(JSON.stringify({ ok: true }));
      return new Response(JSON.stringify({ until, notices: [
        { id: "handover:1", kind: "handover", text: "A customer is waiting for you: “Can I bring my dog?”",
          link: { href: "/client/conversations/c1", label: "Open the conversation" }, at: until },
      ] }));
    }));
    const view = render(<ProntoAiWidget />);
    await act(async () => {});
    const bubble = view.getByRole("button", { name: "Open Pronto AI: 1 new" });
    expect(bubble.textContent).toContain("1");
    fireEvent.click(bubble);
    expect(view.getByText(/Can I bring my dog\?/)).toBeTruthy();
    expect(view.getByRole("link", { name: /Open the conversation/ }).getAttribute("href")).toBe("/client/conversations/c1");
    await act(async () => {});
    expect(calls).toContainEqual({ method: "POST", body: { until } });
    // Closed again: nothing new, no count.
    fireEvent.click(view.getAllByRole("button", { name: "Close Pronto AI" })[0]);
    expect(view.getByRole("button", { name: "Open Pronto AI" })).toBeTruthy();
  });
});
