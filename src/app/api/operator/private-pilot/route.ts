import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { configurePrivatePilot } from "@/lib/private-pilot";
import { privatePilotEnabled } from "@/lib/pilot-policy";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  const actor = await requireUser("operator");
  if (!privatePilotEnabled()) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  try { await configurePrivatePilot(actor, await request.json()); return NextResponse.json({ ok: true }); }
  catch { return NextResponse.json({ error: "Pilot configuration could not be saved. Check business, limits and inactive channels." }, { status: 400 }); }
}
