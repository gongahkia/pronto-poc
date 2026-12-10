import { NextResponse } from "next/server";
import { appBaseUrl } from "@/lib/env";
import { pilotMetaConfig } from "@/lib/channels/instagram-unified";
import {
  recordMetaDataDeletionRequest, revokePilotChannelsForMetaUser, verifyMetaSignedRequest,
} from "@/lib/channels/meta-deauthorization";

// Meta "Data Deletion Request URL". Meta requires a JSON reply with a status URL
// and a confirmation code. Matching connections are revoked (tokens erased) at
// once; the remaining business data is handled by operators, tracked by the code.
export async function POST(request: Request) {
  const config = pilotMetaConfig(); if (!config) return new NextResponse("Unavailable", { status: 404 });
  let userId: string;
  try {
    const text = await request.text(); if (text.length > 16384) return new NextResponse("Too large", { status: 413 });
    userId = verifyMetaSignedRequest(text, config.appSecret).userId;
  } catch { return new NextResponse("Deletion request could not be verified", { status: 400 }); }

  const channels = await revokePilotChannelsForMetaUser(config.appId, userId);
  const code = await recordMetaDataDeletionRequest({ appId: config.appId, metaUserId: userId, channels });
  const url = new URL("/data-deletion", appBaseUrl());
  url.searchParams.set("code", code);
  return NextResponse.json({ url: url.toString(), confirmation_code: code }, { headers: { "Cache-Control": "no-store" } });
}
