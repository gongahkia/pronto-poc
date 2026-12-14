import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { listBoardTokens, listCards, listPeople } from "@/lib/board/store";
import { appBaseUrl } from "@/lib/env";
import { TeamBoard } from "@/components/admin/team-board";

export const metadata = { title: "Team board" };

export default async function BoardPage() {
  const actor = await requireConsoleOperator();
  const [cards, people, tokens] = await Promise.all([listCards(), listPeople(), listBoardTokens(actor.userId)]);
  return (
    <TeamBoard
      me={actor.userId}
      initialCards={cards}
      people={people.map(({ id, name, telegramUsername }) => ({ id, name, telegramUsername }))}
      initialTokens={tokens.map((t) => ({
        id: t.id,
        name: t.name,
        createdAt: new Date(t.created_at).toISOString(),
        lastUsedAt: t.last_used_at ? new Date(t.last_used_at).toISOString() : null,
      }))}
      baseUrl={appBaseUrl().replace(/\/$/, "")}
      telegramReady={Boolean(process.env.TELEGRAM_BOARD_BOT_TOKEN && process.env.TELEGRAM_BOARD_WEBHOOK_SECRET)}
      telegramChatSet={Boolean(process.env.TELEGRAM_BOARD_CHAT_ID)}
    />
  );
}
