import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query, transaction: mocks.transaction }));
import {
  CustomerEraseError,
  customerEraseConfirmation,
  customerIdentifierHash,
  eraseCustomer,
  parseCustomerEraseInput,
  retentionDays,
  runRetentionSweep,
} from "@/lib/privacy-erase";

const clientId = "6f1d6c1e-2b7a-4c8e-9a51-3b0f7d1e2c40";
const channelId = "0a7c3f52-91d4-4e8b-b2a6-5c9e8d7f6a13";
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "standard");
  vi.stubEnv("AUTH_SECRET", "unit-test-auth-secret-with-more-than-32-characters");
});
afterEach(() => vi.unstubAllEnvs());

describe("customer erase input", () => {
  it("requires one channel selector and one identifier", () => {
    const base = { clientId, externalThreadId: "123", confirm: "ERASE 123" };
    expect(() => parseCustomerEraseInput(base)).toThrow(CustomerEraseError);
    expect(() => parseCustomerEraseInput({ ...base, channelId, channelKind: "instagram" })).toThrow(/exactly one of channelId/);
    expect(() => parseCustomerEraseInput({ ...base, channelId, customerHandle: "@diner" })).toThrow(/exactly one of externalThreadId/);
    expect(() => parseCustomerEraseInput({ clientId, channelId, confirm: "ERASE " })).toThrow(/exactly one of externalThreadId/);
    expect(() => parseCustomerEraseInput({ ...base, clientId: "not-a-uuid", channelId })).toThrow(CustomerEraseError);
    expect(() => parseCustomerEraseInput({ ...base, channelKind: "carrier-pigeon" })).toThrow(CustomerEraseError);
  });
  it("requires the typed confirmation unless previewing", () => {
    const input = { action: "erase_customer", clientId, channelKind: "instagram", customerHandle: "@Diner.One" };
    expect(() => parseCustomerEraseInput(input)).toThrow(/ERASE/);
    expect(() => parseCustomerEraseInput({ ...input, confirm: "erase @Diner.One" })).toThrow(/ERASE/);
    expect(() => parseCustomerEraseInput({ ...input, confirm: "ERASE @diner.one" })).toThrow(/ERASE/);
    expect(parseCustomerEraseInput({ ...input, confirm: customerEraseConfirmation("@Diner.One") })).toEqual({
      clientId, channelId: undefined, channelKind: "instagram", identifierKind: "customer_handle", identifier: "@Diner.One", dryRun: false,
    });
    expect(parseCustomerEraseInput({ ...input, dryRun: true }).dryRun).toBe(true);
  });
});

describe("identifier hash", () => {
  it("is keyed, scoped to the business and normalises handles", () => {
    const hash = customerIdentifierHash(clientId, "customer_handle", "@Diner.One");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(customerIdentifierHash(clientId, "customer_handle", "diner.one"));
    expect(hash).not.toBe(customerIdentifierHash(channelId, "customer_handle", "diner.one"));
    expect(hash).not.toBe(customerIdentifierHash(clientId, "external_thread_id", "diner.one"));
    vi.stubEnv("AUTH_SECRET", "a-different-auth-secret-with-more-than-32-characters");
    expect(hash).not.toBe(customerIdentifierHash(clientId, "customer_handle", "diner.one"));
  });
});

describe("refusals before any database access", () => {
  it("refuses erasure on the protected public demo", async () => {
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "protected-demo");
    await expect(eraseCustomer({ userId: "operator" }, {
      clientId, channelId, externalThreadId: "123", confirm: "ERASE 123",
    })).rejects.toThrow(/protected public demo/);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("rejects an unconfirmed erase without touching the database", async () => {
    await expect(eraseCustomer({ userId: "operator" }, { clientId, channelId, externalThreadId: "123" })).rejects.toBeInstanceOf(CustomerEraseError);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("retention setting", () => {
  it("defaults to 180 days, and is off for zero or an unreadable value", async () => {
    expect(retentionDays({})).toBe(180);
    expect(retentionDays({ PRONTO_RETENTION_DAYS: "" })).toBe(180);
    expect(retentionDays({ PRONTO_RETENTION_DAYS: "0" })).toBeNull();
    expect(retentionDays({ PRONTO_RETENTION_DAYS: "-5" })).toBeNull();
    expect(retentionDays({ PRONTO_RETENTION_DAYS: "thirty" })).toBeNull();
    expect(retentionDays({ PRONTO_RETENTION_DAYS: " 90 " })).toBe(90);
    vi.stubEnv("PRONTO_RETENTION_DAYS", "0");
    expect(await runRetentionSweep()).toEqual({ status: "disabled" });
    vi.stubEnv("PRONTO_RETENTION_DAYS", "30");
    vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE", "protected-demo");
    expect(await runRetentionSweep()).toEqual({ status: "disabled" });
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("never throws into the worker loop", async () => {
    vi.stubEnv("PRONTO_RETENTION_DAYS", "30");
    mocks.query.mockRejectedValue(new Error("database unavailable"));
    expect(await runRetentionSweep()).toEqual({ status: "failed" });
  });
});

describe("data deletion page", () => {
  it("states the timeframe and retention only when the founders have configured them", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Page } = await import("@/app/(pilot-legal)/data-deletion/page");
    vi.stubEnv("PRONTO_PRIVACY_DELETION_TIMEFRAME", "");
    vi.stubEnv("PRONTO_RETENTION_DAYS", "0");
    const unset = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(unset).toContain("tell you the expected timeframe when we acknowledge");
    expect(unset).toContain("permanently deletes");
    expect(unset).not.toContain("automatically deletes");
    vi.stubEnv("PRONTO_PRIVACY_DELETION_TIMEFRAME", "30 days");
    vi.stubEnv("PRONTO_RETENTION_DAYS", "180");
    const configured = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(configured).toContain("within 30 days of verifying");
    expect(configured).toContain("automatically deletes pilot conversations 180 days after their last message");
  });
});
