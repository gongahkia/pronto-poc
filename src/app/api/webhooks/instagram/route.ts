import { NextResponse } from "next/server";
import { pilotMetaConfig, equalSecret } from "@/lib/channels/instagram-unified";
import { verifyInstagramSignature } from "@/lib/channels/instagram";
import { ingestPilotInstagramPayload } from "@/lib/channels/instagram-pilot-webhook";
import { classifyWebhookFailure, recordWebhookFailure } from "@/lib/channels/webhook-failure";
import { isBodyWithinLimit } from "@/lib/http-limits";

export async function GET(request: Request) {
  const config = pilotMetaConfig(), url = new URL(request.url);
  if (!config) return new NextResponse("Unavailable", { status: 404 });
  if (url.searchParams.get("hub.mode") !== "subscribe" || !equalSecret(url.searchParams.get("hub.verify_token") ?? "", config.verifyToken) || !url.searchParams.get("hub.challenge"))
    return new NextResponse("Forbidden", { status: 403 });
  return new NextResponse(url.searchParams.get("hub.challenge"), { headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: Request) {
  const config = pilotMetaConfig(); if (!config) return new NextResponse("Unavailable", { status: 404 });
  const raw = await request.text();
  if (!isBodyWithinLimit(raw)) return new NextResponse("Payload too large", { status: 413 });
  if (!verifyInstagramSignature(raw, request.headers.get("x-hub-signature-256"), config.appSecret)) {
    await recordWebhookFailure("signature_rejected");
    return new NextResponse("Invalid signature", { status: 401 });
  }
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(raw); } catch (error) { await recordWebhookFailure("invalid_payload", error); return new NextResponse("Invalid JSON", { status: 400 }); }
  try { return NextResponse.json(await ingestPilotInstagramPayload(payload)); }
  catch (error) {
    // 503 makes Meta retry, so the message isn't lost while the cause is fixed.
    await recordWebhookFailure(classifyWebhookFailure(error), error);
    return new NextResponse("Instagram ingestion failed", { status: 503 });
  }
}
