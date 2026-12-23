// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn(), createClient: vi.fn(async () => "c1"), invite: vi.fn(), revoke: vi.fn(async () => {}), link: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => ({ userId: "op", role: "operator", clientId: null })) }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
vi.mock("@/lib/audit", () => ({ recordAuditLog: vi.fn() }));
vi.mock("@/lib/pilot-policy", () => ({ privatePilotEnabled: () => true }));
vi.mock("@/lib/create-client", () => ({ createClient: mocks.createClient, ClientCreationError: class extends Error {} }));
vi.mock("@/lib/workspace-invitations", () => ({ inviteWorkspaceOwner: mocks.invite, revokeWorkspaceInvitation: mocks.revoke }));
vi.mock("@/lib/password-reset", () => ({ createPasswordResetLink: mocks.link }));
import { POST as addUser } from "@/app/api/operator/clients/[clientId]/users/route";
import { POST as removeUser } from "@/app/api/operator/clients/[clientId]/users/[userId]/delete/route";
import { POST as createBusiness } from "@/app/api/operator/clients/route";
import { POST as invite } from "@/app/api/operator/workspace-invitations/route";
import { POST as resetLink } from "@/app/api/operator/password-resets/route";

// What the proxy passes on for an agent key, and a browser request from the admin.
const agent = { authorization: "Bearer pbt_fixture", "x-pronto-agent-admin": "1" };
const browser = { origin: "http://localhost:3000", host: "localhost:3000" };
const send = (headers: Record<string, string>, body: Record<string, string> = {}) => {
  const form = new FormData(); for (const [key, value] of Object.entries(body)) form.set(key, value);
  return new Request("http://localhost:3000/api/operator", { method: "POST", headers, body: form });
};
const params = { params: Promise.resolve({ clientId: "c1", userId: "u1" }) };
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("APP_BASE_URL", "http://localhost:3000"); });

it("never lets an agent key add, invite or remove someone, or make a reset link", async () => {
  const user = { name: "New", email: "new@fixture.invalid", password: "fixture-password", role: "operator" };
  const refused = [await addUser(send(agent, user), params), await removeUser(send(agent), params), await invite(send(agent)),
    await resetLink(send(agent)), await createBusiness(send(agent, { name: "Sample Bistro", initialUserEmail: user.email }))];
  expect(refused.map(response => response.status)).toEqual([403, 403, 403, 403, 403]);
  for (const called of Object.values(mocks)) expect(called).not.toHaveBeenCalled();
});

it("still lets an agent key create a business without a login", async () => {
  expect(await (await createBusiness(send(agent, { name: "Sample Bistro" }))).json()).toEqual({ ok: true, clientId: "c1" });
});

it("still works for an operator signed in through the browser", async () => {
  mocks.query.mockResolvedValue({ rows: [{ id: "u1", email: "old@fixture.invalid", role: "client" }] });
  expect((await removeUser(send(browser), params)).status).toBe(200);
  expect((await createBusiness(send(browser, { name: "Sample Bistro", initialUserEmail: "new@fixture.invalid" }))).status).toBe(200);
});
