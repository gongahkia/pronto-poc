import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { publicAppUrl } from "@/lib/http/redirect";
import { completePilotInstagram } from "@/lib/channels/instagram-pilot";
export async function GET(request: Request) {
  const url = new URL(request.url), actor = await getSessionUser();
  const destination = publicAppUrl("/client/setup", request.url);
  const nonce = /(?:^|;\s*)pronto_instagram_pilot_nonce=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  try {
    if (!actor || url.searchParams.has("error") || !url.searchParams.get("code")) throw new Error("Authorisation incomplete.");
    const result = await completePilotInstagram(actor, { state: url.searchParams.get("state") ?? "", nonce, code: url.searchParams.get("code")! });
    destination.searchParams.set("connection", result.subscribed ? "connected" : "subscription-check");
  } catch { destination.searchParams.set("connection", "failed"); }
  const response = NextResponse.redirect(destination, 303);
  response.cookies.set("pronto_instagram_pilot_nonce", "", { maxAge: 0, path: "/api/client/instagram-unified/callback" });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
