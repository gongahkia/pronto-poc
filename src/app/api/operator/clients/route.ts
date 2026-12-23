import { assertSameOrigin } from "@/lib/http/csrf";
import { NextResponse } from "next/server";
import { refuseAgentKey } from "@/lib/http/agent-key";
import { requireUser } from "@/lib/auth";
import { createClient, ClientCreationError } from "@/lib/create-client";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const actor = await requireUser("operator");
  const form = await request.formData();
  // An agent may create a business, but not a login with it.
  const refused = [...form.keys()].some((key) => key.startsWith("initialUser")) ? refuseAgentKey(request) : null;
  if (refused) return refused;
  try {
    return NextResponse.json({
      ok: true,
      clientId: await createClient(actor, form),
    });
  } catch (error) {
    if (error instanceof ClientCreationError)
      return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
