import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { pilotMetaConfig } from "@/lib/channels/instagram-unified";
import { disablePilotConnection } from "@/lib/channels/instagram-pilot";
import { query } from "@/lib/db";

export async function POST(request: Request) {
  const config = pilotMetaConfig(); if (!config) return new NextResponse("Unavailable", { status: 404 });
  try {
    const text = await request.text(); if (text.length > 16384) return new NextResponse("Too large", { status: 413 });
    const [signature, body, extra] = (new URLSearchParams(text).get("signed_request") ?? "").split(".");
    if (!signature || !body || extra) throw new Error("Invalid signature.");
    const expected = createHmac("sha256", config.appSecret).update(body).digest(), supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error("Invalid signature.");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (payload.algorithm !== "HMAC-SHA256" || typeof payload.user_id !== "string" || !/^\d+$/.test(payload.user_id)) throw new Error("Invalid account.");
    const channels = (await query<{ id: string; client_id: string }>(`select id,client_id from channels where kind='instagram'
      and settings->>'privatePilot'='true' and settings->>'metaAppId'=$1 and settings->>'metaSystemUserId'=$2`, [config.appId, payload.user_id])).rows;
    for (const channel of channels) await disablePilotConnection(channel.client_id, channel.id, "revoked");
    return NextResponse.json({ ok: true });
  } catch { return new NextResponse("Deauthorisation could not be verified", { status: 400 }); }
}
