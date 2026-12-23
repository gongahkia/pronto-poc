import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { appBaseUrl } from "@/lib/env";
import { assertSameOrigin } from "@/lib/http/csrf";
import { createPasswordResetLink } from "@/lib/password-reset";
import { privatePilotEnabled } from "@/lib/pilot-policy";

/** Creates a one-time reset link for {clientId, email}. The link is shown once and can't be read back. */
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  // Whoever holds a reset link can take over the account, so agent keys can't make one.
  if (request.headers.has("authorization")) return NextResponse.json({ error: "Sign in to Pronto Admin to create a reset link." }, { status: 403 });
  const actor = await requireUser("operator");
  if (!privatePilotEnabled()) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  try {
    const link = await createPasswordResetLink(actor, await request.json());
    // The token stays in the fragment, so it never reaches server logs.
    return NextResponse.json({ id: link.id, expiresAt: link.expiresAt, url: `${appBaseUrl()}/reset-password#token=${link.token}` },
      { headers: { "Cache-Control": "no-store" } });
  } catch { return NextResponse.json({ error: "Reset link could not be created. Check the business and the email they sign in with." }, { status: 400 }); }
}
