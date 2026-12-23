import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), complete: vi.fn(), record: vi.fn(async () => {}) }));
vi.mock("@/lib/auth", () => ({ getSessionUser: mocks.user }));
vi.mock("@/lib/channels/instagram-pilot", () => ({ completePilotInstagram: mocks.complete, recordInstagramConnectionFailure: mocks.record }));
import { GET } from "@/app/api/client/instagram-unified/callback/route";
import { InstagramConnectionError } from "@/lib/channels/instagram-connection-result";

const owner = { role: "client", clientId: "c1" };
const visit = async (query: string) => {
  const response = await GET(new Request(`http://localhost:3000/api/client/instagram-unified/callback?${query}`));
  return Object.fromEntries(new URL(response.headers.get("location")!).searchParams);
};
beforeEach(() => { vi.clearAllMocks(); mocks.user.mockResolvedValue(owner); });

it("returns the owner to setup with what happened", async () => {
  mocks.complete.mockResolvedValueOnce({ subscribed: true, activated: true });
  expect(await visit("state=s&code=c")).toEqual({ connection: "connected" });
  mocks.complete.mockResolvedValueOnce({ subscribed: false, activated: false, reason: "message_delivery" });
  expect(await visit("state=s&code=c")).toEqual({ connection: "subscription-check", reason: "message_delivery" });
  expect(mocks.record).not.toHaveBeenCalled();
});

it("gives a known reason, never the raw error, and tells operators", async () => {
  expect(await visit("error=access_denied")).toEqual({ connection: "failed", reason: "cancelled" });
  for (const [error, reason] of [[new InstagramConnectionError("several_accounts"), "several_accounts"],
    [Object.assign(new Error("duplicate key"), { constraint: "channels_private_instagram_account_idx" }), "account_in_use"],
    [new Error("private detail"), "meta_unavailable"]] as const) {
    mocks.complete.mockRejectedValueOnce(error);
    expect(await visit("state=s&code=c")).toEqual({ connection: "failed", reason });
    expect(mocks.record).toHaveBeenLastCalledWith(owner, reason);
  }
});
