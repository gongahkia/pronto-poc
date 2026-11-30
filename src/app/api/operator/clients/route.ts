import { assertSameOrigin } from "@/lib/http/csrf";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createClient, ClientCreationError } from "@/lib/create-client";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const actor = await requireUser("operator");
  try {
    return NextResponse.json({
      ok: true,
      clientId: await createClient(actor, await request.formData()),
    });
  } catch (error) {
    if (error instanceof ClientCreationError)
      return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
