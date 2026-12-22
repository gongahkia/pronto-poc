// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const record = vi.hoisted(() => vi.fn());
vi.mock("@/lib/error-tracking", () => ({ recordErrorEvent: record }));
import { classifyWebhookFailure, recordWebhookFailure, resetWebhookFailures } from "@/lib/channels/webhook-failure";

beforeEach(() => { record.mockReset(); resetWebhookFailures(); });

describe("Instagram webhook failures", () => {
  it("names the kind of failure", () => {
    expect(classifyWebhookFailure(Object.assign(new Error("x"), { code: "57P01" }))).toBe("database");
    expect(classifyWebhookFailure(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe("database");
    expect(classifyWebhookFailure(new Error("Invalid Instagram batch."))).toBe("invalid_payload");
    expect(classifyWebhookFailure(new Error("Instagram account routing is ambiguous."))).toBe("account_routing");
    expect(classifyWebhookFailure(new Error("anything else"))).toBe("processing");
  });
  it("saves no error text, which could quote a customer", async () => {
    await recordWebhookFailure("processing", new Error("customer 17890000000000001 said hello"));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ eventName: "instagram.webhook_processing", source: "webhook", severity: "error" }));
    expect(JSON.stringify(record.mock.calls)).not.toMatch(/1789|hello/);
  });
  it("saves a repeated failure at most every ten minutes, per kind", async () => {
    expect(await recordWebhookFailure("database", undefined, 0)).toBe(true);
    expect(await recordWebhookFailure("database", undefined, 599_999)).toBe(false);
    expect(await recordWebhookFailure("signature_rejected", undefined, 1)).toBe(true);
    expect(await recordWebhookFailure("database", undefined, 600_000)).toBe(true);
  });
});
