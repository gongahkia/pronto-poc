import { z } from "zod";
import { boardCaller, boardFailure, boardJson } from "../../../lib/http";
import { createBoardToken, listBoardTokens } from "../../../lib/store";

// Agent keys for the signed-in person. Managed from the browser only: a key
// can't mint or list keys.
export async function GET(request: Request) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    return boardJson({ keys: await listBoardTokens(actor.personId) });
  } catch (error) {
    return boardFailure(error);
  }
}

export async function POST(request: Request) {
  const actor = await boardCaller(request, "api", { tokens: false });
  if (actor instanceof Response) return actor;
  try {
    const { name } = z.object({ name: z.string() }).parse(await request.json());
    return boardJson(await createBoardToken(actor.personId, name), 201);
  } catch (error) {
    return boardFailure(error);
  }
}
