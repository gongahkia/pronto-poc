import { NextResponse } from "next/server";

// Render's health check. It doesn't touch the database, so it never keeps
// the Neon compute awake on its own.
export function GET() {
  return NextResponse.json({ ok: true });
}
