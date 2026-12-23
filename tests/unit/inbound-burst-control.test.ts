// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({
  query: db.query,
  transaction: async (work: (client: { query: typeof db.query }) => unknown) => work({ query: db.query }),
}));
import { debounceInboundJob, inboundDebounceSeconds, prepareCustomerTurn, senderTurnsPerHour } from "@/lib/channels/inbound-coalesce";

const job = { id: "job-1", client_id: "client", conversation_id: "conversation", message_id: "m1", sequence: "10" };
type Row = { id: string; message_id: string; status: string; coalesced_into: string | null; attempt_count: number; body: string;
  unsupported: string | null; paused: string | null };
const later = (index: number, extra: Partial<Row> = {}): Row => ({ id: `job-${index}`, message_id: `m${index}`, status: "pending",
  coalesced_into: null, attempt_count: 0, body: `Message ${index}`, unsupported: null, paused: null, ...extra });

function database(turns: number, rows: Row[]) {
  db.query.mockImplementation(async (text: unknown) => {
    const sql = String(text ?? "");
    if (sql.includes("count(*)::int as turns")) return { rows: [{ turns }], rowCount: 1 };
    if (sql.includes("select id, body, metadata")) return { rows: [{ id: "m1", body: "Message 1" }], rowCount: 1 };
    if (sql.includes("from inbound_jobs j join messages")) return { rows, rowCount: rows.length };
    return { rows: [], rowCount: 0 };
  });
}
const updates = () => db.query.mock.calls.filter(([sql]) => String(sql).includes("skip_reason = 'coalesced'"));

describe("inbound burst control", () => {
  beforeEach(() => db.query.mockReset());
  afterEach(() => vi.unstubAllEnvs());

  it("reads debounce and per-sender limits with safe defaults", () => {
    expect(inboundDebounceSeconds()).toBe(8);
    expect(senderTurnsPerHour()).toBe(20);
    vi.stubEnv("PRONTO_INBOUND_DEBOUNCE_SECONDS", "0"); expect(inboundDebounceSeconds()).toBe(0);
    vi.stubEnv("PRONTO_INBOUND_DEBOUNCE_SECONDS", "600"); expect(inboundDebounceSeconds()).toBe(60);
    vi.stubEnv("PRONTO_INBOUND_DEBOUNCE_SECONDS", "soon"); expect(inboundDebounceSeconds()).toBe(8);
    vi.stubEnv("PRONTO_SENDER_TURNS_PER_HOUR", "5"); expect(senderTurnsPerHour()).toBe(5);
    vi.stubEnv("PRONTO_SENDER_TURNS_PER_HOUR", "0"); expect(senderTurnsPerHour()).toBe(20);
  });

  it("holds the new job and slides earlier unclaimed jobs within three debounce periods", async () => {
    db.query.mockResolvedValue({ rows: [], rowCount: 1 });
    await debounceInboundJob({ query: db.query }, job, 8);
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query.mock.calls[1][1]).toEqual(["job-1", "client", "conversation", 8, 24]);
    expect(String(db.query.mock.calls[1][0])).toContain("status = 'pending' and attempt_count = 0");
    db.query.mockClear();
    await debounceInboundJob({ query: db.query }, job, 0);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("answers later unclaimed messages in one turn and marks them coalesced", async () => {
    database(0, [later(2), later(3)]);
    expect(await prepareCustomerTurn(job)).toEqual({ kind: "turn", text: "Message 1\nMessage 2\nMessage 3", messageIds: ["m1", "m2", "m3"], edits: 0 });
    expect(updates()).toHaveLength(1);
    expect(updates()[0][1]).toEqual(["client", ["job-2", "job-3"], "job-1"]);
  });

  it("stops at unsupported media or paused messages and respects the message cap", async () => {
    database(0, [later(2), later(3, { unsupported: "image" }), later(4)]);
    expect(await prepareCustomerTurn(job)).toMatchObject({ messageIds: ["m1", "m2"] });
    db.query.mockReset(); database(0, [later(2, { paused: "true" }), later(3)]);
    expect(await prepareCustomerTurn(job)).toMatchObject({ messageIds: ["m1"] });
    expect(updates()).toHaveLength(0);
    db.query.mockReset(); database(0, [later(2), later(3), later(4)]);
    expect(await prepareCustomerTurn(job, { maxMessages: 2 })).toMatchObject({ messageIds: ["m1", "m2"] });
  });

  it("re-uses messages absorbed by an earlier attempt of the same job", async () => {
    database(0, [later(2, { status: "skipped", coalesced_into: "job-1" }), later(3)]);
    expect(await prepareCustomerTurn(job)).toMatchObject({ text: "Message 1\nMessage 2\nMessage 3" });
    expect(updates()[0][1]).toEqual(["client", ["job-3"], "job-1"]);
  });

  it("hands over instead of calling the model once the sender reaches the hourly cap", async () => {
    database(20, [later(2)]);
    expect(await prepareCustomerTurn(job)).toEqual({ kind: "limited", turns: 20 });
    expect(updates()).toHaveLength(0);
    db.query.mockReset(); database(2, []);
    expect(await prepareCustomerTurn(job, { turnsPerHour: 2 })).toMatchObject({ kind: "limited" });
  });
});
