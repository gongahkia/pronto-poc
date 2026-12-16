import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { enterTenantContext } from "@/lib/tenant-context";
import { assertSameOrigin } from "@/lib/http/csrf";
import { logWarn } from "@/lib/logger";
import { selfServeUIEnabled } from "@/lib/self-serve/settings";
import { listNotices, markNoticesRead } from "@/lib/pronto-ai/notices";

// What Pronto AI raises in the owner's chat by itself: new handovers and
// recurring gaps. GET lists unread ones; POST {until} marks them read.

export const dynamic = "force-dynamic";

const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

async function member() {
  if (!selfServeUIEnabled()) return { error: json({ error: "Pronto AI is not enabled." }, 404) };
  const user = await getSessionUser();
  if (!user) return { error: json({ error: "Sign in to continue." }, 401) };
  if (user.role !== "client" || !user.clientId) return { error: json({ error: "A business membership is required." }, 403) };
  enterTenantContext(user);
  return { user };
}

export async function GET() {
  const { user, error } = await member();
  if (error) return error;
  try {
    return json(await listNotices(user));
  } catch (cause) {
    logWarn("pronto_ai.notices_failed", { clientId: user.clientId, error: cause });
    return json({ error: "Pronto AI couldn’t check for updates." }, 503);
  }
}

export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const { user, error } = await member();
  if (error) return error;
  try {
    const { until } = z.object({ until: z.iso.datetime() }).parse(await request.json());
    await markNoticesRead(user, until);
    return json({ ok: true });
  } catch (cause) {
    if (cause instanceof z.ZodError || cause instanceof SyntaxError) return json({ error: "Send the time you read up to." }, 400);
    logWarn("pronto_ai.notices_read_failed", { clientId: user.clientId, error: cause });
    return json({ error: "Couldn’t save that." }, 503);
  }
}
