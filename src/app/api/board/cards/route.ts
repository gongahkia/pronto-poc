import { z } from "zod";
import { BOARD_STATUSES, createCard, listCards } from "@/lib/board/store";
import { boardCaller, boardFailure, boardJson } from "@/lib/board/http";

// GET /api/board/cards?status=todo&assignee=keith — list cards.
// POST /api/board/cards {title, description?, status?, assignee?, dueDate?} — create one.
export async function GET(request: Request) {
  const actor = await boardCaller(request, "api");
  if (actor instanceof Response) return actor;
  try {
    const params = new URL(request.url).searchParams;
    const status = z.enum(BOARD_STATUSES).optional().parse(params.get("status") ?? undefined);
    return boardJson({ cards: await listCards({ status, assignee: params.get("assignee") ?? undefined }) });
  } catch (error) {
    return boardFailure(error);
  }
}

export async function POST(request: Request) {
  const actor = await boardCaller(request, "api");
  if (actor instanceof Response) return actor;
  try {
    return boardJson({ card: await createCard(actor, await request.json()) }, 201);
  } catch (error) {
    return boardFailure(error);
  }
}
