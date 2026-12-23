import { assertSameOrigin } from "@/lib/http/csrf";
import { NextResponse } from "next/server";
import { refuseAgentKey } from "@/lib/http/agent-key";
import { recordAuditLog } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { canAccessClient } from "@/lib/rbac";

const MIN_PASSWORD_LENGTH = 8;

type Context = { params: Promise<{ clientId: string }> };

function userActionResult(
  clientId: string,
  key: "error" | "ok",
  message: string,
): NextResponse {
  return NextResponse.json({ clientId, [key === "error" ? "error" : "message"]: message, ok: key === "ok" }, { status: key === "error" ? 400 : 200 });
}

export async function POST(request: Request, context: Context) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const refused = refuseAgentKey(request);
  if (refused) return refused;

  const actor = await requireUser("operator");
  const { clientId } = await context.params;
  if (!canAccessClient(actor, clientId)) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }

  const clientResult = await query<{ id: string }>(
    "select id from clients where id = $1 limit 1",
    [clientId],
  );
  if (!clientResult.rows[0]) {
    return NextResponse.json({ error: "Client not found." }, { status: 404 });
  }

  const form = await request.formData();
  const name = String(form.get("name") ?? "").trim();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const role = String(form.get("role") ?? "client").trim();

  // Operators are created only in the admin console, which asks for an authenticator code.
  if (role !== "client") {
    return userActionResult(clientId, "error", role === "operator"
      ? "Create operators from Pronto Admin, which asks for your authenticator code." : "Invalid role.");
  }
  if (!name || !email || !password) {
    return userActionResult(
      clientId,
      "error",
      "Name, email, and password are all required.",
    );
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return userActionResult(
      clientId,
      "error",
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }

  const existing = await query<{ id: string }>(
    "select id from users where email = $1 limit 1",
    [email],
  );
  if (existing.rows[0]) {
    return userActionResult(
      clientId,
      "error",
      "Email is already in use.",
    );
  }

  const passwordHash = await hashPassword(password);
  const inserted = await query<{ id: string }>(
    `insert into users (client_id, email, name, role, password_hash)
     values ($1, $2, $3, $4, $5)
     returning id`,
    [clientId, email, name, role, passwordHash],
  );

  await recordAuditLog({
    clientId,
    actorUserId: actor.userId,
    action: "client_user.created",
    targetType: "user",
    targetId: inserted.rows[0].id,
    metadata: { email, name, role },
  });

  return userActionResult(
    clientId,
    "ok",
    `Added ${email}.`,
  );
}
