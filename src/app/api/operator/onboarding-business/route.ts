import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { enterTenantContext } from "@/lib/tenant-context";
import { onboardBusiness } from "@/lib/operator-onboarding";
import { appBaseUrl } from "@/lib/env";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const actor = await getSessionUser();
  if (!actor)
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (actor.role !== "operator")
    return NextResponse.json({ error: "Operator required." }, { status: 403 });
  if (!privatePilotEnabled())
    return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  enterTenantContext(actor);
  try {
    const result = await onboardBusiness(actor, await request.json());
    return NextResponse.json(
      {
        clientId: result.clientId,
        url: `${appBaseUrl()}/invite#token=${result.invitation.token}`,
        expiresAt: result.invitation.expiresAt,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Setup could not finish. Check the owner email, limits and existing accounts. Retry the same details to recover a lost response; customer replies remain off.",
      },
      { status: 409 },
    );
  }
}
