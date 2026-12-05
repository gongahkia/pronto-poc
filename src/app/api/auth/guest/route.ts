import { NextResponse } from "next/server";
import { establishSession } from "@/lib/auth";
import { safeReturnTo } from "@/lib/auth-navigation";
import { DemoError } from "@/lib/customer-demo-boundary";
import { customerSimulatorEnabled } from "@/lib/customer-simulator-policy";
import { createGuestReviewer, guestDisplayName } from "@/lib/guest-access";
import { guestAccessEnabled } from "@/lib/guest-policy";
import { assertSameOrigin } from "@/lib/http/csrf";
import { publicAppUrl } from "@/lib/http/redirect";

// Starts a reviewer session for the shared demo. Only exists on demo deployments (see guestAccessEnabled).
export async function POST(request: Request) {
  if (!guestAccessEnabled()) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const form = await request.formData();
  const returnTo = safeReturnTo(form.get("next"));
  const visitor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("user-agent") || "unknown";
  try {
    const name=form.get('name');
    const user = await createGuestReviewer(name===null || typeof name==='string' && !name.trim() ? guestDisplayName() : name, visitor);
    await establishSession(user);
  } catch (error) {
    const message = error instanceof DemoError ? error.message : "Could not start a demo session. Please retry shortly.";
    if (error instanceof DemoError || !customerSimulatorEnabled()) {
      const back = publicAppUrl("/demo", request.url);
      back.searchParams.set("error", message);
      if (returnTo) back.searchParams.set("next", returnTo);
      return NextResponse.redirect(back, 303);
    }
    return NextResponse.json({ error: message }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.redirect(publicAppUrl(returnTo ?? "/demo", request.url), 303);
}
