import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateMetadata } from "@/app/client/layout";
import { getSessionUser } from "@/lib/auth";
import { query } from "@/lib/db";

vi.mock("@/lib/auth", () => ({ getSessionUser: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: vi.fn() }));

const owner = {
  userId: "owner-1",
  role: "client" as const,
  clientId: "client-1",
  email: "owner@example.test",
  name: "Workspace owner",
};

describe("client tab title", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it("uses the fixed pre-prod title without looking up the workspace", async () => {
    vi.stubEnv("PRONTO_ENVIRONMENT", "staging");
    expect(await generateMetadata()).toEqual({ title: "Pronto (pre-prod)" });
    expect(getSessionUser).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("looks up only the signed-in client's name in production", async () => {
    vi.stubEnv("PRONTO_ENVIRONMENT", "production");
    vi.mocked(getSessionUser).mockResolvedValue(owner);
    vi.mocked(query).mockResolvedValue({
      rows: [{ name: "Cedar Café" }], command: "SELECT", rowCount: 1, oid: 0, fields: [],
    });

    expect(await generateMetadata()).toEqual({ title: "Pronto (Cedar Café)" });
    expect(query).toHaveBeenCalledExactlyOnceWith("select name from clients where id = $1", [owner.clientId]);
  });

  it("uses a generic production title without a client membership", async () => {
    vi.stubEnv("PRONTO_ENVIRONMENT", "production");
    vi.mocked(getSessionUser).mockResolvedValue({ ...owner, role: "operator" });
    expect(await generateMetadata()).toEqual({ title: "Pronto" });
    expect(query).not.toHaveBeenCalled();
  });

  it("inherits the default title outside the configured pilot environments", async () => {
    vi.stubEnv("PRONTO_ENVIRONMENT", "");
    expect(await generateMetadata()).toEqual({});
    expect(getSessionUser).not.toHaveBeenCalled();
  });
});
