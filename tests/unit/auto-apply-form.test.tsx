import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AutoApplyForm } from "@/components/auto-apply-form";
import { ConversationFilterForm } from "@/components/reporting-panels";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("applies conversation selections immediately and batches typed changes", () => {
  vi.useFakeTimers();
  render(<ConversationFilterForm action="/client/conversations" filters={{}} autoApply />);
  const search = screen.getByRole("searchbox");
  expect(screen.queryByRole("button", { name: "Apply filters" })).toBeNull();
  fireEvent.change(search, { target: { value: "ho" } });
  fireEvent.change(search, { target: { value: "hours" } });
  expect(replace).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(300));
  expect(replace).toHaveBeenLastCalledWith("/client/conversations?q=hours", { scroll: false });

  fireEvent.change(search, { target: { value: "menu" } });
  fireEvent.change(screen.getByLabelText("Channel"), { target: { value: "instagram" } });
  expect(replace).toHaveBeenLastCalledWith("/client/conversations?q=menu&channel=instagram", { scroll: false });
  act(() => vi.advanceTimersByTime(300));
  expect(replace).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
  expect(replace).toHaveBeenLastCalledWith("/client/conversations", { scroll: false });
  expect((search as HTMLInputElement).value).toBe("");
});

it("applies a valid usage month as soon as it is selected", () => {
  render(<AutoApplyForm action="/client/settings">
    <label>Usage month<input type="month" name="month" defaultValue="2026-12" required /></label>
  </AutoApplyForm>);
  const month = screen.getByLabelText("Usage month");
  fireEvent.change(month, { target: { value: "" } });
  expect(replace).not.toHaveBeenCalled();
  fireEvent.change(month, { target: { value: "2026-11" } });
  expect(replace).toHaveBeenCalledWith("/client/settings?month=2026-11", { scroll: false });
});
