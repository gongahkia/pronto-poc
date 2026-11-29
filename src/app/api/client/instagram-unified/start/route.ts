import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { startPilotInstagram } from "@/lib/channels/instagram-pilot";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  const actor = await requireUser("client");
  try {
    const started = await startPilotInstagram(actor);
    const response = NextResponse.json({ url: started.url }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set("pronto_instagram_pilot_nonce", started.nonce, { httpOnly: true, sameSite: "lax", secure: new URL(request.url).protocol === "https:", maxAge: 600, path: "/api/client/instagram-unified/callback" });
    return response;
  } catch { return NextResponse.json({ error: "Instagram connection is unavailable. Ask Pronto to check your workspace and account setup." }, { status: 409 }); }
}
