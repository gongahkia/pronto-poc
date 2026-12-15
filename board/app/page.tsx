import { boardSettings } from "../lib/access";
import { sessionPerson } from "../lib/session";
import { listCards, listPeople } from "../lib/store";
import { BoardShell } from "../components/board-shell";
import { SignIn } from "../components/sign-in";
import { TeamBoard } from "../components/team-board";

export const dynamic = "force-dynamic";

export default async function BoardPage() {
  const person = await sessionPerson();
  if (!person) {
    const { botUsername, chatId } = await boardSettings();
    return <SignIn botUsername={botUsername} ready={Boolean(botUsername && chatId)} />;
  }
  const [cards, people] = await Promise.all([listCards(), listPeople()]);
  return (
    <BoardShell name={person.name}>
      <TeamBoard me={person.id} initialCards={cards} people={people} />
    </BoardShell>
  );
}
