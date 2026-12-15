import { listPeople } from "../../../lib/store";
import { boardCaller, boardFailure, boardJson } from "../../../lib/http";

// GET /api/people — the people cards can be assigned to.
export async function GET(request: Request) {
  const actor = await boardCaller(request, "api");
  if (actor instanceof Response) return actor;
  try {
    const people = await listPeople();
    return boardJson({ people: people.map(({ id, name, telegramUsername }) => ({ id, name, telegramUsername })) });
  } catch (error) {
    return boardFailure(error);
  }
}
