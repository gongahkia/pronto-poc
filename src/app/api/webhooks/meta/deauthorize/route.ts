import { NextResponse } from "next/server";
import { pilotMetaConfig } from "@/lib/channels/instagram-unified";
import { revokePilotChannelsForMetaUser, verifyMetaSignedRequest } from "@/lib/channels/meta-deauthorization";

// Meta "Deauthorize callback URL": the user removed the app. Revoke matching
// private-pilot connections; stored tokens are erased by disablePilotConnection.
export async function POST(request: Request) {
  const config = pilotMetaConfig(); if (!config) return new NextResponse("Unavailable", { status: 404 });
  try {
    const text = await request.text(); if (text.length > 16384) return new NextResponse("Too large", { status: 413 });
    const { userId } = verifyMetaSignedRequest(text, config.appSecret);
    await revokePilotChannelsForMetaUser(config.appId, userId);
    return NextResponse.json({ ok: true });
  } catch { return new NextResponse("Deauthorisation could not be verified", { status: 400 }); }
}
