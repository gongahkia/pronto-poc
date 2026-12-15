import { NextResponse } from "next/server";
import { boardCaller, boardFailure } from "../../../../lib/http";
import { revokeBoardToken } from "../../../../lib/store";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    await revokeBoardToken(actor.personId, (await params).id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return boardFailure(error);
  }
}
