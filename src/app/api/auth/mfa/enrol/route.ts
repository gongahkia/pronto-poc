import { NextResponse } from "next/server";
import { z } from "zod";
import { establishSession, getMfaEnrolmentUser, getSessionUser } from "@/lib/auth";
import { signedInDestination } from "@/lib/auth-navigation";
import { query } from "@/lib/db";
import { assertSameOrigin } from "@/lib/http/csrf";
import { MfaError, beginMfaEnrolment, confirmMfaEnrolment, regenerateRecoveryCodes } from "@/lib/mfa";
import type { User } from "@/lib/types";

const input = z.object({
  action: z.enum(["start", "confirm", "regenerate_codes"]),
  code: z.string().trim().max(32).optional(),
});

const respond = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// Operator authenticator setup. Works from the restricted enrolment-only session or a full session.
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const user = await getMfaEnrolmentUser();
  if (!user) return respond({ error: "Sign in as an operator to set up authenticator sign-in." }, 401);
  let data: z.infer<typeof input>;
  try { data = input.parse(await request.json()); }
  catch { return respond({ error: "Invalid request." }, 400); }
  try {
    if (data.action === "start") {
      const started = await beginMfaEnrolment(user, data.code);
      return respond({ manualKey: started.manualKey, secret: started.secret, otpauthUri: started.otpauthUri });
    }
    if (data.action === "confirm") {
      const { recoveryCodes } = await confirmMfaEnrolment(user, data.code ?? "");
      const row = (await query<User>("select * from users where id = $1", [user.userId])).rows[0];
      await establishSession(row, { mfa: true });
      return respond({ recoveryCodes, next: signedInDestination(row.role) });
    }
    if (!await getSessionUser()) return respond({ error: "Finish signing in first." }, 401);
    return respond(await regenerateRecoveryCodes(user, data.code ?? ""));
  } catch (error) {
    if (error instanceof MfaError) return respond({ error: error.message, code: error.code }, 400);
    return respond({ error: "Authenticator setup is unavailable. Check PRONTO_SECRETS_KEY and retry." }, 503);
  }
}
