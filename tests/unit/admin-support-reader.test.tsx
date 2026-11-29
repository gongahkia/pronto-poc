import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SupportReader } from "@/components/admin/support-reader";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("audited support reader privacy", () => {
  it("discards a delayed transcript after close and requires a new reason on reopen", async () => {
    let finish!: (value: Response) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    render(
      <SupportReader clientId="business-a" conversationId="conversation-a" />,
    );
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Open audited support view"));
    fireEvent.change(screen.getByLabelText(/Support reason/), {
      target: { value: "Investigate synthetic pilot case" },
    });
    fireEvent.click(screen.getByText("Record reason and view messages"));
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Close support view"));
    await act(async () => {
      finish(
        new Response(
          JSON.stringify({
            messages: [
              {
                id: "m",
                sender_role: "customer",
                body: "PRIVATE DELAYED MESSAGE",
                created_at: "2026-11-29T00:00:00Z",
              },
            ],
            truncated: false,
          }),
        ),
      );
    });
    fireEvent.click(screen.getByText("Open audited support view"));
    expect(screen.queryByText("PRIVATE DELAYED MESSAGE")).toBeNull();
    expect(
      (screen.getByLabelText(/Support reason/) as HTMLTextAreaElement).value,
    ).toBe("");
    expect(
      (screen.getByText("Record reason and view messages") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
  it("clears a displayed transcript on close and shows Singapore timestamps", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              messages: [
                {
                  id: "m",
                  sender_role: "customer",
                  body: "SUPPORT FIXTURE",
                  created_at: "2026-11-29T00:00:00Z",
                },
              ],
              notes: [
                {
                  id: "note",
                  body: "PRIVATE OWNER NOTE",
                  author_name: "Owner",
                  created_at: "2026-11-29T00:00:00Z",
                },
              ],
              truncated: false,
            }),
          ),
      ),
    );
    render(
      <SupportReader clientId="business-a" conversationId="conversation-a" />,
    );
    fireEvent.click(screen.getByText("Open audited support view"));
    fireEvent.change(screen.getByLabelText(/Support reason/), {
      target: { value: "Investigate synthetic pilot case" },
    });
    fireEvent.click(screen.getByText("Record reason and view messages"));
    await waitFor(() =>
      expect(screen.getByText("SUPPORT FIXTURE")).toBeTruthy(),
    );
    expect(screen.getAllByText(/8:00 am/).length).toBeGreaterThan(0);
    expect(
      screen.getByRole("complementary", { name: "Private owner notes" }),
    ).toBeTruthy();
    expect(
      screen.getByText("PRIVATE OWNER NOTE").closest("aside"),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Close support view"));
    expect(screen.queryByText("SUPPORT FIXTURE")).toBeNull();
    expect(screen.queryByText("PRIVATE OWNER NOTE")).toBeNull();
  });
});
