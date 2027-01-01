import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { consoleBusiness } from "@/lib/operator-console";
import { Panel, dateLabel } from "@/components/admin/primitives";
import { ActionForm, Field } from "@/components/admin/action-form";
import { ChatRetentionForm } from "@/components/admin/chat-retention-form";
import { getChatRetention } from "@/lib/chat-retention";
export default async function BusinessSettings({
  params,
}: {
  params: Promise<{ clientId: string }>;
}) {
  const actor = await requireConsoleOperator();
  const { clientId } = await params;
  if (!z.uuid().safeParse(clientId).success) notFound();
  const data = await consoleBusiness(actor, clientId);
  if (!data) notFound();
  const { business, settings } = data;
  const retention = await getChatRetention(clientId);
  return (
    <>
      <Link
        href={`/admin/businesses/${clientId}`}
        className="tap-target text-sm text-accent"
      >
        ← {business.name}
      </Link>
      <h1 className="text-2xl font-semibold">Settings</h1>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel
          title="Reply controls"
        >
          {settings && (
            <p className="text-sm">
              {settings.response_provider} · {settings.response_model}
            </p>
          )}
          {settings && !settings.paused && (
            <ActionForm
              endpoint="/api/operator/console"
              json
              values={{ action: "pause", clientId }}
              label="Pause customer replies"
              confirm="Pause customer replies and suppress queued work for this business?"
              confirmTone="danger"
            />
          )}
          {settings && (
            <div className="space-y-2 border-t border-line pt-3">
              <p className="text-sm font-medium">
                Owner chat first: {settings.owner_chat_first ? "On" : "Off"}
              </p>
              <ActionForm
                endpoint="/api/operator/console"
                json
                values={{ action: "set_owner_chat_first", clientId, enabled: !settings.owner_chat_first }}
                label={settings.owner_chat_first ? "Turn off owner chat first" : "Turn on owner chat first"}
              />
            </div>
          )}
          <details>
            <summary className="cursor-pointer text-sm text-accent">
              {settings ? "Edit daily allowances" : "Configure private pilot"}
            </summary>
            <ActionForm
              endpoint="/api/operator/private-pilot"
              json
              values={{ clientId }}
              label="Save pilot configuration"
            >
              <Field
                name="dailyCallLimit"
                label="Daily model call limit"
                type="number"
                min={1}
                max={10000}
                value={settings?.daily_call_limit ?? 100}
              />
              <Field
                name="dailyTokenLimit"
                label="Daily reserved token limit"
                type="number"
                min={1000}
                max={100000000}
                value={Number(settings?.daily_token_limit ?? 100000)}
              />
            </ActionForm>
          </details>
        </Panel>
        <Panel
          id="invitations" title="Owner invitations"
        >
          <ActionForm
            endpoint="/api/operator/workspace-invitations"
            json
            values={{ clientId }}
            label="Create owner invitation"
          >
            <Field name="name" label="Authorized owner name" />
            <Field name="email" type="email" label="Owner email" />
          </ActionForm>
          {data.invitations.map((invite) => (
            <div
              key={invite.id}
              className="space-y-2 border-t border-line pt-3"
            >
              <p className="break-all text-sm">
                {invite.name} · {invite.email}
              </p>
              <p className="text-xs text-muted">
                {invite.accepted_at
                  ? "Accepted"
                  : invite.revoked_at
                    ? "Revoked"
                    : invite.expired
                      ? "Expired"
                      : "Pending"}{" "}
                · expires {dateLabel(invite.expires_at)}
              </p>
              {!invite.accepted_at && !invite.revoked_at && (
                <ActionForm
                  endpoint="/api/operator/workspace-invitations"
                  json
                  values={{ action: "revoke", clientId, id: invite.id }}
                  label="Revoke invitation"
                />
              )}
            </div>
          ))}
        </Panel>
        <Panel id="password-reset" title="Password reset">
          {data.staff.length === 0 ? (
            <p className="text-sm text-muted">No business accounts yet.</p>
          ) : (
            <>
              <p className="text-sm text-muted">
                Make sure who is asking first, then share the link privately. It
                works once and expires after 24 hours. A new link cancels the old
                one.
              </p>
              <ActionForm
                endpoint="/api/operator/password-resets"
                json
                values={{ clientId }}
                label="Create reset link"
                linkName="reset link"
                linkNote="Copy it now: it can’t be shown again, only replaced."
              >
                <label className="block text-sm">
                  <span className="mb-1 block text-muted">Who needs it</span>
                  <select name="email" required className="w-full min-w-0 rounded-lg border border-line bg-input px-3 py-2">
                    {data.staff.map((user) => (
                      <option key={user.id} value={user.email}>
                        {user.name} · {user.email}
                      </option>
                    ))}
                  </select>
                </label>
              </ActionForm>
            </>
          )}
        </Panel>
        <Panel id="chat-retention" title="How long to keep chats">
          <ChatRetentionForm clientId={clientId} initial={retention} />
        </Panel>
      </div>
      <Panel
        title="Staff permissions"
      >
        {data.staff.length === 0 && (
          <p className="text-sm text-muted">No business accounts yet.</p>
        )}
        {data.staff.map((user) => (
          <div key={user.id} className="border-b border-line pb-3">
            <p className="font-medium">{user.name}</p>
            <p className="break-all text-sm text-muted">{user.email}</p>
            <p className="mt-1 break-words text-xs text-muted">
              {user.permissions.join(", ") || "No capabilities granted"}
            </p>
          </div>
        ))}
      </Panel>
    </>
  );
}
