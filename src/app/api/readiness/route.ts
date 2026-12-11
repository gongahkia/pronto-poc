import { NextResponse } from "next/server";
import { runReadinessChecks } from "@/lib/readiness";

export async function GET() {
  const checks = await runReadinessChecks();
  const ready = checks.every((check) => check.status === "pass");
  return NextResponse.json(
    {
      status: ready ? "ready" : "not_ready",
    },
    {
      status: ready ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
