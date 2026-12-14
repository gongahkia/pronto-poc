import { Panel } from "@/components/admin/primitives";
import { ActionForm, Field } from "@/components/admin/action-form";
import { MfaEnrolment } from "@/components/auth/mfa-enrolment";
import { SessionControls } from "@/components/auth/session-controls";
import { getMfaState } from "@/lib/mfa";
import { operatorMfaRequired } from "@/lib/mfa-policy";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { sessionTtlSeconds } from "@/lib/session-token";
import { BoardAccess } from "@/components/admin/board-access";
import { listBoardTokens, listPeople } from "@/lib/board/store";
import { appBaseUrl } from "@/lib/env";

export const dynamic = "force-dynamic";

const adminField =
  "block text-sm [&_input]:mt-1 [&_input]:w-full [&_input]:rounded-lg [&_input]:border [&_input]:border-line [&_input]:bg-input [&_input]:px-3 [&_input]:py-2";

export default async function AdminSecurity({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requireConsoleOperator();
  const params = await searchParams;
  const [state, people, tokens] = await Promise.all([
    getMfaState(actor.userId),
    listPeople(),
    listBoardTokens(actor.userId),
  ]);
  return (
    <>
      <h1 className="sr-only">Security</h1>
      {params.recovery === "1" && (
        <p role="status" className="rounded-lg border border-warning bg-warning-bg p-3 text-sm">
          You signed in with a recovery code ({state.recoveryCodesRemaining} left). Replace your authenticator below.
        </p>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel
          title="Authenticator sign-in"
          description={state.enabled
            ? `On. ${state.recoveryCodesRemaining} unused recovery codes remain.`
            : operatorMfaRequired() ? "Required on this deployment." : "Optional on this deployment; once on, it is always checked."}
        >
          <MfaEnrolment enabled={state.enabled} continueTo="/admin/security" />
        </Panel>
        <Panel title="Your sessions" description={`Operator sessions last ${sessionTtlSeconds("operator") / 3600} hours.`}>
          <SessionControls
            returnTo="/admin/security"
            passwordStatus={typeof params.password === "string" ? params.password : undefined}
            buttonClassName="ui-button px-4 py-2 text-sm"
            fieldClassName={adminField}
          />
        </Panel>
        <Panel
          title="Sign another user out"
          description="Ends every session of a business staff member or operator, for example after a lost device. Audited."
        >
          <ActionForm
            endpoint="/api/operator/console"
            json
            values={{ action: "revoke_sessions" }}
            label="Sign out everywhere"
            confirm="Sign this account out of every device?"
            confirmTone="danger"
          >
            <Field name="email" label="Account email" type="email" />
            <Field name="reason" label="Reason (recorded in the audit log)" />
            <Field name="mfaCode" label="Your current authenticator code" required={state.enabled} />
          </ActionForm>
        </Panel>
        <div className="lg:col-span-2">
          <Panel
            title="Telegram bot and agent access"
            description="For the team board: link your Telegram account and give agents a token that acts as you."
          >
            <BoardAccess
              me={actor.userId}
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
          </Panel>
        </div>
      </div>
    </>
  );
}
