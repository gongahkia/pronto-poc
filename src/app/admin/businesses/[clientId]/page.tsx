import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { WorkList } from "@/components/admin/work-list";
import { consoleBusiness, consoleWork } from "@/lib/operator-console";
import { onboardingRequiredFields } from "@/lib/onboarding";
import { channelEvidenceKinds } from "@/lib/managed-approvals";
import { Panel, Badge, Metric, dateLabel } from "@/components/admin/primitives";
import { ActionForm, Field } from "@/components/admin/action-form";
import { SupportReader } from "@/components/admin/support-reader";
const label = (key: string) =>
  key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
export default async function BusinessPage({
  params,
}: {
  params: Promise<{ clientId: string }>;
}) {
  const actor = await requireConsoleOperator();
  const { clientId } = await params;
  if (!z.uuid().safeParse(clientId).success) notFound();
  const [data, work] = await Promise.all([
    consoleBusiness(actor, clientId),
    consoleWork(actor, clientId),
  ]);
  if (!data) notFound();
  const { business, settings, usage, reservation } = data;
  const stagesReady = [
    "profile",
    "communications",
    "knowledge",
    "testing",
  ].every((key) =>
    data.stages.some(
      (stage) =>
        stage.stage === key && ["approved", "active"].includes(stage.state),
    ),
  );
  return (
    <>
      <Link href="/admin" className="text-sm text-accent">
        ← All businesses
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{business.name}</h1>
          <p className="mt-1 text-sm text-muted">
            {business.slug} · {business.status}
          </p>
        </div>
        <Badge warning={!settings || settings.paused}>
          {!settings
            ? "Setup needed"
            : settings.paused
              ? "Replies paused"
              : "Replies enabled"}
        </Badge>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label="Calls today (UTC)"
          value={`${reservation.calls} / ${settings?.daily_call_limit ?? "—"}`}
        />
        <Metric
          label="Token allowance used (UTC)"
          value={`${Number(reservation.reserved_tokens).toLocaleString()} / ${settings ? Number(settings.daily_token_limit).toLocaleString() : "—"}`}
        />
        <Metric
          label={`Delivered Pronto replies · ${usage.month}`}
          value={usage.deliveredReplies}
        />
        <Metric
          label="Provider-reported tokens this month"
          value={(
            usage.providerInputTokens + usage.providerOutputTokens
          ).toLocaleString()}
          detail={`${usage.estimatedInputTokens + usage.estimatedOutputTokens} estimated tokens counted separately`}
        />
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel
          title="Reply controls"
          description="Owners enable replies after activation. Pausing also stops queued replies."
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
            />
          )}
          <details>
            <summary className="cursor-pointer text-sm text-accent">
              {settings ? "Edit daily allowances" : "Configure private pilot"}
            </summary>
            <p className="my-3 text-xs text-muted">
              Configuration requires inactive channels. Reservations include
              failed calls and are separate from provider usage.
            </p>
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
          title="Owner invitations"
          description="Private setup links. Email is not sent automatically."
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
      </div>
      <section id="work" className="scroll-mt-6">
        <Panel title="Work">
          {work.length ? (
            <WorkList items={work} scoped />
          ) : (
            <p className="text-sm text-muted">No queued or stopped work.</p>
          )}
        </Panel>
      </section>
      <Panel
        title="Instagram & channel readiness"
        description="Connect, verify and activate each account."
      >
        {data.channels.length === 0 && (
          <p className="text-sm text-muted">
            No channel connected. Invite the business owner to connect Instagram
            in Settings.
          </p>
        )}
        {data.channels.map((channel) => {
          const ready = Boolean(
            settings &&
              channel.activation.revision &&
              channel.activation.approval &&
              stagesReady &&
              channelEvidenceKinds.every((kind) =>
                channel.activation.evidence.includes(kind),
              ) &&
              channel.last_health_status === "healthy",
          );
          return (
            <article
              key={channel.id}
              id={`channel-${channel.id}`}
              className="space-y-4 rounded-xl border border-line p-4"
            >
              <div className="flex flex-wrap justify-between gap-2">
                <h3 className="font-medium">
                  {channel.name} · {channel.kind}
                </h3>
                <Badge>{channel.status}</Badge>
              </div>
              <p className="text-sm text-muted">
                Account: {channel.external_id ?? "Not connected"} · Connection:{" "}
                {channel.connection_state ?? "Not recorded"} · Health:{" "}
                {channel.last_health_status ?? "Not checked"} (
                {dateLabel(channel.last_health_check_at)})
              </p>
              <p className="break-all text-xs text-muted">
                Current revision: {channel.activation.revision ?? "Unavailable"}
              </p>
              <div className="flex flex-wrap gap-2">
                <Badge warning={!channel.activation.approval}>
                  {channel.activation.approval
                    ? "Business approved"
                    : "Business approval required"}
                </Badge>
                {channelEvidenceKinds.map((kind) => (
                  <Badge
                    key={kind}
                    warning={!channel.activation.evidence.includes(kind)}
                  >
                    {label(kind)}:{" "}
                    {channel.activation.evidence.includes(kind)
                      ? "recorded"
                      : "required"}
                  </Badge>
                ))}
              </div>
              <ActionForm
                endpoint="/api/operator/channel-health"
                values={{ clientId, channelId: channel.id }}
                label="Check connection"
              />
              {channel.activation.revision && (
                <>
                  <details>
                    <summary className="cursor-pointer text-sm text-accent">
                      Record activation evidence
                    </summary>
                    <div className="mt-3">
                      <ActionForm
                        endpoint="/api/operator/channels/activation"
                        values={{
                          clientId,
                          channelId: channel.id,
                          revision: channel.activation.revision,
                          action: "evidence",
                        }}
                        label="Record evidence"
                      >
                        <label className="block text-sm">
                          Evidence type
                          <select
                            name="checkKind"
                            className="mt-1 block w-full rounded-lg border border-line bg-input p-2"
                          >
                            {channelEvidenceKinds.map((kind) => (
                              <option key={kind} value={kind}>
                                {label(kind)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <Field
                          name="details"
                          label="Observed result and evidence reference"
                        />
                      </ActionForm>
                    </div>
                  </details>
                  <ActionForm
                    endpoint="/api/operator/channels/activation"
                    values={{
                      clientId,
                      channelId: channel.id,
                      revision: channel.activation.revision,
                      action: "activate",
                    }}
                    disabled={!ready || channel.status === "active"}
                    label={
                      channel.status === "active"
                        ? "Channel active"
                        : "Activate approved channel"
                    }
                    confirm="Activate this exact approved channel revision? Customer replies remain subject to the business pause control."
                  />
                  {!ready && channel.status !== "active" && (
                    <p className="text-xs text-muted">
                      Complete the requirements above and onboarding approval.
                      Server checks also validate private inference, connection
                      and published business rules.
                    </p>
                  )}
                </>
              )}
            </article>
          );
        })}
      </Panel>
      <Panel
        title="Business onboarding"
        description="Changes require renewed owner approval."
      >
        {data.stages.map((stage) => {
          const required = onboardingRequiredFields(stage.stage);
          return (
            <details
              key={`${stage.stage}-${stage.revision}`}
              className="rounded-xl border border-line p-4"
            >
              <summary className="cursor-pointer font-medium capitalize">
                {stage.stage}{" "}
                <span className="ml-2 text-xs font-normal text-muted">
                  {stage.state} · revision {stage.revision}
                </span>
              </summary>
              <div className="mt-4">
                <ActionForm
                  endpoint="/api/operator/onboarding"
                  values={{
                    clientId,
                    stage: stage.stage,
                    revision: stage.revision,
                  }}
                  label="Apply stage action"
                >
                  {required.details.map((key) => (
                    <Field
                      key={key}
                      name={`detail.${key}`}
                      label={label(key)}
                      value={
                        typeof stage.details[key] === "string"
                          ? (stage.details[key] as string)
                          : ""
                      }
                      required={false}
                    />
                  ))}
                  {required.evidence.map((key) => (
                    <Field
                      key={key}
                      name={`evidence.${key}`}
                      label={`${label(key)} evidence`}
                      value={
                        typeof stage.evidence[key] === "string"
                          ? (stage.evidence[key] as string)
                          : ""
                      }
                      required={false}
                    />
                  ))}
                  <label className="block text-sm">
                    Blockers (one per line)
                    <textarea
                      className="mt-1 w-full rounded-lg border border-line bg-input p-2"
                      name="blockers"
                      defaultValue={stage.blockers.join("\n")}
                    />
                  </label>
                  <label className="block text-sm">
                    Action
                    <select
                      name="action"
                      className="mt-1 block w-full rounded-lg border border-line bg-input p-2"
                    >
                      <option value="save">Save draft</option>
                      <option value="submit">Submit for business review</option>
                      {stage.stage === "activation" &&
                        stage.state === "approved" && (
                          <option value="activate">
                            Complete approved onboarding activation
                          </option>
                        )}
                    </select>
                  </label>
                </ActionForm>
              </div>
            </details>
          );
        })}
      </Panel>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel
          title="Staff permissions"
          description="Business accounts and their explicit grants. Manage changes through the authenticated operator CLI."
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
        <section id="usage" className="scroll-mt-6">
          <Panel
            title={`Usage · ${usage.month}`}
            description="Reasoning is included in output tokens. Costs are not configured."
          >
            <p className="text-sm">
              {usage.generationCalls} generation calls · {usage.internalCalls}{" "}
              internal calls · {usage.embeddingCalls} embedding calls
            </p>
            <p className="text-sm text-muted">
              Provider input: {usage.providerInputTokens.toLocaleString()} ·
              output: {usage.providerOutputTokens.toLocaleString()} · reported
              reasoning:{" "}
              {usage.reasoningReportedCalls
                ? usage.reasoningTokens.toLocaleString()
                : "Unknown"}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Calls</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.models.map((model) => (
                    <tr key={`${model.provider}/${model.model}`}>
                      <td className="py-2">
                        {model.provider} · {model.model}
                      </td>
                      <td>{model.calls.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted">
              {usage.providerReportedCalls} measured calls ·{" "}
              {usage.estimatedCalls} estimated calls
            </p>
            {usage.breakdown.map((row) => (
              <div
                key={row.purpose}
                className="flex justify-between gap-3 border-b border-line py-2 text-sm"
              >
                <span>{row.purpose}</span>
                <span>
                  {row.calls} calls · {row.inputTokens.toLocaleString()} in /{" "}
                  {row.outputTokens.toLocaleString()} out
                </span>
              </div>
            ))}
          </Panel>
        </section>
      </div>
      <Panel
        title="Conversation support"
        description="Latest 50 conversations. Transcript access requires an audited support reason."
      >
        {data.conversations.length === 0 && (
          <p className="text-sm text-muted">No conversations recorded.</p>
        )}
        {data.conversations.map((conversation) => (
          <div
            key={conversation.id}
            id={`conversation-${conversation.id}`}
            className="rounded-lg border border-line p-4"
          >
            <p className="break-all font-mono text-xs">{conversation.id}</p>
            <p className="my-2 text-xs text-muted">
              {conversation.status} · latest activity{" "}
              {dateLabel(conversation.last_message_at)}
            </p>
            <SupportReader
              clientId={clientId}
              conversationId={conversation.id}
            />
          </div>
        ))}
      </Panel>
      <Panel title="Recent audit activity" description="Latest 50 events.">
        {data.audit.map((event) => (
          <div
            key={event.id}
            className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-sm"
          >
            <div>
              <p className="break-all">{event.action}</p>
              <p className="text-xs text-muted">
                {event.actor_name ?? "System"} · {event.target_type}
              </p>
            </div>
            <time className="text-xs text-muted">
              {dateLabel(event.created_at)}
            </time>
          </div>
        ))}
      </Panel>
    </>
  );
}
