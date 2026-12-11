import { pollConsoleHealth } from "@/lib/operator-health-poll";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { getEnvironmentStatus } from "@/lib/operator-environments";
import { CustomerEraseError } from "@/lib/privacy-erase";
import {
  consoleAction,
  consoleEraseCustomer,
  consoleServiceLog,
  createConsoleOperator,
  readSupportTranscript,
} from "@/lib/operator-console";
import { MfaError } from "@/lib/mfa";
import { revokeSessionsAsOperator } from "@/lib/session-admin";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const actor = await getSessionUser();
  const response = (body: unknown, status = 200) =>
    NextResponse.json(body, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  if (!actor) return response({ error: "Sign in required." }, 401);
  if (actor.role !== "operator")
    return response({ error: "Operator access required." }, 403);
  if (!privatePilotEnabled()) return response({ error: "Unavailable." }, 404);
  enterTenantContext(actor);
  try {
    const input = await request.json();
    if (input.action === "poll_health")
      return response(await pollConsoleHealth(actor, input));
    if (input.action === "service_log")
      return response({ entries: await consoleServiceLog(actor) });
    if (input.action === "environment_status")
      return response(await getEnvironmentStatus());
    if (input.action === "support")
      return response(await readSupportTranscript(actor, input));
    if (input.action === "create_operator")
      return response(await createConsoleOperator(actor, input));
    if (input.action === "revoke_sessions")
      return response(await revokeSessionsAsOperator(actor, input));
    if (input.action === "erase_customer")
      return response({ ok: true, ...(await consoleEraseCustomer(actor, input)) });
    return response({ ok: true, ...(await consoleAction(actor, input)) });
  } catch (error) {
    if (error instanceof MfaError)
      return response({ error: error.message, mfa: error.code }, 403);
    if (error instanceof CustomerEraseError)
      return response({ error: error.message }, 422);
    return response(
      {
        error:
          "Action could not be completed. Check the current business, item and required fields, then reload before retrying.",
      },
      409,
    );
  }
}
