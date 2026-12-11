import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ actor: vi.fn(), clients: vi.fn(), query: vi.fn(), client: vi.fn(), detail: vi.fn(), messages: vi.fn(), escalation: vi.fn(), audit: vi.fn(), sources: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSessionUser: mocks.actor }));
vi.mock("@/lib/dashboard", () => ({ getClients: mocks.clients, getClient: mocks.client, getChannels: vi.fn(), getKnowledgeSources: mocks.sources, getConversationTriageDetail: mocks.detail, getConversationMessages: mocks.messages, getConversationActionableEscalation: mocks.escalation }));
vi.mock("@/lib/audit", () => ({ recordAuditLog: mocks.audit }));
vi.mock("@/lib/knowledge/submissions", () => ({ listSourceSubmissions: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/knowledge/suggestions", () => ({ listKnowledgeSuggestions: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/knowledge/review-items", () => ({ listKnowledgeReviewItems: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/knowledge/refresh", () => ({ getKnowledgeRefreshRequests: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/assistant-drafts", () => ({ getAssistantDraft: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
import { GET } from "@/app/api/operator/inspect/route";
beforeEach(() => { vi.clearAllMocks(); });
describe("headless administration access", () => {
  it("rejects anonymous inspection before reading any business data", async () => {
    mocks.actor.mockResolvedValue(null);
    expect((await GET(new Request("http://localhost/api/operator/inspect"))).status).toBe(401);
    expect(mocks.clients).not.toHaveBeenCalled(); expect(mocks.query).not.toHaveBeenCalled();
  });
  it("rejects a business account even when it supplies another tenant ID", async () => {
    mocks.actor.mockResolvedValue({ role: "client", clientId: "tenant-a" });
    expect((await GET(new Request("http://localhost/api/operator/inspect?clientId=tenant-b"))).status).toBe(403);
    expect(mocks.clients).not.toHaveBeenCalled(); expect(mocks.query).not.toHaveBeenCalled();
  });
  it("allows an operator and prevents browser caching of administrative data", async () => {
    mocks.actor.mockResolvedValue({ role: "operator", userId: "operator", clientId: null });
    mocks.clients.mockResolvedValue([{ id: "tenant-a", name: "Synthetic restaurant" }]);
    const response = await GET(new Request("http://localhost/api/operator/inspect?view=clients"));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ clients: [{ id: "tenant-a" }] });
  });
  it("requires a reason for transcript and knowledge reads and audits them without content", async () => {
    const clientId = "6f1d6c1e-2b7a-4c8e-9a51-3b0f7d1e2c40";
    const conversationId = "0a7c3f52-91d4-4e8b-b2a6-5c9e8d7f6a13";
    mocks.actor.mockResolvedValue({ role: "operator", userId: "operator-1", clientId: null });
    mocks.client.mockResolvedValue({ id: clientId, name: "Synthetic restaurant" });
    mocks.detail.mockResolvedValue({ id: conversationId });
    mocks.messages.mockResolvedValue([{ body: "TRANSCRIPT CANARY" }]);
    mocks.escalation.mockResolvedValue(null);
    mocks.sources.mockResolvedValue([{ content: "KNOWLEDGE CANARY" }]);
    const url = (view: string, reason?: string) => `http://localhost/api/operator/inspect?view=${view}&clientId=${clientId}&conversationId=${conversationId}${reason === undefined ? "" : `&reason=${encodeURIComponent(reason)}`}`;
    for (const view of ["conversation", "conversations", "knowledge"]) {
      expect((await GET(new Request(url(view)))).status).toBe(400);
      expect((await GET(new Request(url(view, "short")))).status).toBe(400);
    }
    expect(mocks.messages).not.toHaveBeenCalled();
    expect(mocks.sources).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();

    const response = await GET(new Request(url("conversation", "Customer deletion request triage")));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("TRANSCRIPT CANARY");
    expect(mocks.audit).toHaveBeenCalledWith({ clientId, actorUserId: "operator-1", action: "operator.inspect_read",
      targetType: "conversation", targetId: conversationId, metadata: { view: "conversation", reason: "Customer deletion request triage" } });
    expect((await GET(new Request(url("knowledge", "Reviewing source for onboarding")))).status).toBe(200);
    expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({ targetType: "client", targetId: clientId,
      metadata: { view: "knowledge", reason: "Reviewing source for onboarding" } }));
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toMatch(/CANARY/);
  });
  it("does not return a transcript when the audit record cannot be written", async () => {
    const clientId = "6f1d6c1e-2b7a-4c8e-9a51-3b0f7d1e2c40";
    mocks.actor.mockResolvedValue({ role: "operator", userId: "operator-1", clientId: null });
    mocks.client.mockResolvedValue({ id: clientId });
    mocks.detail.mockResolvedValue({ id: "conversation" });
    mocks.audit.mockRejectedValue(new Error("audit unavailable"));
    await expect(GET(new Request(`http://localhost/api/operator/inspect?view=conversation&clientId=${clientId}&conversationId=0a7c3f52-91d4-4e8b-b2a6-5c9e8d7f6a13&reason=Customer%20request%20review`))).rejects.toThrow();
    expect(mocks.messages).not.toHaveBeenCalled();
  });
});
