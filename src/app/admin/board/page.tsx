import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { listCards, listPeople } from "@/lib/board/store";
import { TeamBoard } from "@/components/admin/team-board";

export const metadata = { title: "Team board" };

export default async function BoardPage() {
  const actor = await requireConsoleOperator();
  const [cards, people] = await Promise.all([listCards(), listPeople()]);
  return (
    <TeamBoard
      me={actor.userId}
      initialCards={cards}
      people={people.map(({ id, name, telegramUsername }) => ({ id, name, telegramUsername }))}
    />
  );
}
