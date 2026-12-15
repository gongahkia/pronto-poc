import { deleteCard, getCard, updateCard } from "../../../../lib/store";
import { boardCaller, boardFailure, boardJson } from "../../../../lib/http";

// /api/cards/12 (card number) or /api/cards/<uuid>.
type Context = { params: Promise<{ ref: string }> };

export async function GET(request: Request, { params }: Context) {
  const actor = await boardCaller(request, "api");
  if (actor instanceof Response) return actor;
  try {
    return boardJson({ card: await getCard((await params).ref) });
  } catch (error) {
    return boardFailure(error);
  }
}

// PATCH {title?, description?, status?, assignee? (null clears), dueDate? (null clears), position?}
export async function PATCH(request: Request, { params }: Context) {
  const actor = await boardCaller(request, "api");
  if (actor instanceof Response) return actor;
  try {
    return boardJson({ card: await updateCard(actor, (await params).ref, await request.json()) });
  } catch (error) {
    return boardFailure(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const actor = await boardCaller(request, "api");
  if (actor instanceof Response) return actor;
  try {
    return boardJson({ deleted: await deleteCard(actor, (await params).ref) });
  } catch (error) {
    return boardFailure(error);
  }
}
