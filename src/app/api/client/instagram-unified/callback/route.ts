import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { publicAppUrl } from "@/lib/http/redirect";
import { InstagramConnectionError, instagramConnectionReason } from "@/lib/channels/instagram-connection-result";
import { completePilotInstagram, recordInstagramConnectionFailure } from "@/lib/channels/instagram-pilot";
export async function GET(request: Request) {
  const url = new URL(request.url), actor = await getSessionUser();
  const destination = publicAppUrl("/client/setup", request.url);
  const nonce = /(?:^|;\s*)pronto_instagram_pilot_nonce=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  try {
    if (!actor || url.searchParams.has("error") || !url.searchParams.get("code")) throw new InstagramConnectionError("cancelled", "Authorisation incomplete.");
    const result = await completePilotInstagram(actor, { state: url.searchParams.get("state") ?? "", nonce, code: url.searchParams.get("code")! });
    destination.searchParams.set("connection", result.subscribed ? "connected" : "subscription-check");
    if (result.reason) destination.searchParams.set("reason", result.reason);
  } catch (error) {
    const reason = instagramConnectionReason(error);
    destination.searchParams.set("connection", "failed");
    destination.searchParams.set("reason", reason);
    await recordInstagramConnectionFailure(actor, reason).catch(() => {});
  }
  const response = NextResponse.redirect(destination, 303);
  response.cookies.set("pronto_instagram_pilot_nonce", "", { maxAge: 0, path: "/api/client/instagram-unified/callback" });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
