// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool, query } from "@/lib/db";
import { enterTenantContext } from "@/lib/tenant-context";
import { inviteWorkspaceOwner, acceptWorkspaceInvitation, revokeWorkspaceInvitation } from "@/lib/workspace-invitations";
import { verifyPassword } from "@/lib/password";
import type { SessionUser } from "@/lib/auth";

const suite = process.env.PRONTO_RUN_DB_TESTS === "1" ? describe : describe.skip;
suite("private owner invitations", () => {
  let actor: SessionUser, clients: string[];
  beforeEach(async () => {
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED", "1"); vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "0");
    enterTenantContext({ role: "operator", clientId: null });
    clients = [randomUUID(), randomUUID()];
    for (const id of clients) await query("insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$1::text,$1::text,'fnb','Clear')", [id]);
    const id = randomUUID();
    await query("insert into users(id,email,name,role,password_hash) values($1::uuid,$1::text||'@fixture.invalid','Operator','operator','!')", [id]);
    actor = { userId: id, role: "operator", clientId: null, name: "Operator", email: id + "@fixture.invalid" };
  });
  afterEach(async () => {
    enterTenantContext({ role: "operator", clientId: null });
    await query("delete from clients where id=any($1::uuid[])", [clients]);
    await query("delete from users where id=$1", [actor.userId]); vi.unstubAllEnvs();
  });
  afterAll(async () => { await getPool().end(); });
  const email = () => randomUUID() + "@fixture.invalid";
  it("stores only a token hash, grants scoped owner permissions and consumes once under concurrency", async () => {
    const invitedEmail = email();
    const invitation = await inviteWorkspaceOwner(actor, { clientId: clients[0], email: invitedEmail, name: "Owner" });
    const stored = (await query("select * from workspace_invitations where id=$1", [invitation.id])).rows[0];
    expect(JSON.stringify(stored)).not.toContain(invitation.token);
    const results = await Promise.allSettled([1, 2].map(() => acceptWorkspaceInvitation({ token: invitation.token, email: invitedEmail, password: "private-pilot-password" })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const user = (await query("select * from users where email=$1", [invitedEmail])).rows[0];
    expect(user.client_id).toBe(clients[0]); expect(await verifyPassword("private-pilot-password", user.password_hash)).toBe(true);
    const permissions = (await query("select client_id from staff_permission_grants where user_id=$1", [user.id])).rows;
    expect(permissions).toHaveLength(6); expect(permissions.every(p => p.client_id === clients[0])).toBe(true);
  });
  it("rejects a wrong email, expired invitation and revoked/replaced links", async () => {
    const invitedEmail = email(), input = { clientId: clients[0], email: invitedEmail, name: "Owner" };
    const first = await inviteWorkspaceOwner(actor, input);
    await expect(acceptWorkspaceInvitation({ token: first.token, email: email(), password: "private-pilot-password" })).rejects.toThrow();
    const second = await inviteWorkspaceOwner(actor, input);
    await expect(acceptWorkspaceInvitation({ token: first.token, email: invitedEmail, password: "private-pilot-password" })).rejects.toThrow();
    await revokeWorkspaceInvitation(actor, clients[0], second.id);
    await expect(acceptWorkspaceInvitation({ token: second.token, email: invitedEmail, password: "private-pilot-password" })).rejects.toThrow();
    const third = await inviteWorkspaceOwner(actor, input);
    await query("update workspace_invitations set expires_at=now()-interval '1 second' where id=$1", [third.id]);
    await expect(acceptWorkspaceInvitation({ token: third.token, email: invitedEmail, password: "private-pilot-password" })).rejects.toThrow();
  });
  it("rejects cross-business revocation, nonoperators and public demo deployments", async () => {
    const invitation = await inviteWorkspaceOwner(actor, { clientId: clients[0], email: email(), name: "Owner" });
    await expect(revokeWorkspaceInvitation(actor, clients[1], invitation.id)).rejects.toThrow();
    await expect(inviteWorkspaceOwner({ ...actor, role: "client", clientId: clients[0] }, {})).rejects.toThrow();
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED", "1");
    await expect(inviteWorkspaceOwner(actor, {})).rejects.toThrow("unavailable");
  });
});
