import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { WorkList } from "@/components/admin/work-list";
import { consoleBusiness, consoleWork } from "@/lib/operator-console";
import { Panel, Badge, Metric, dateLabel } from "@/components/admin/primitives";
import { Activity, Coins, Send, Hash, Settings } from "lucide-react";
import { ChannelDiagnostics } from "@/components/admin/channel-diagnostics";
import { AuditLog } from "@/components/admin/audit-log";
import { AutoRefresh } from "@/components/auto-refresh";
import { SupportReader } from "@/components/admin/support-reader";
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
  return (
    <>
      <AutoRefresh />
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
        <div className="flex items-center gap-3">
          <Link
            href={`/admin/businesses/${clientId}/settings`}
            className="ui-button inline-flex items-center gap-2 px-4 py-2 text-sm"
          >
            <Settings size={16} aria-hidden="true" />
            Settings
          </Link>
          <Badge warning={!settings || settings.paused}>
            {!settings
              ? "Setup needed"
              : settings.paused
                ? "Replies paused"
                : "Replies enabled"}
          </Badge>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          icon={<Activity size={19} />}
          label="Calls today (UTC)"
          value={`${reservation.calls} / ${settings?.daily_call_limit ?? "—"}`}
        />
        <Metric
          icon={<Hash size={19} />}
          label="Token allowance used (UTC)"
          value={`${Number(reservation.reserved_tokens).toLocaleString()} / ${settings ? Number(settings.daily_token_limit).toLocaleString() : "—"}`}
        />
        <Metric
          icon={<Send size={19} />}
          label={`Delivered Pronto replies · ${usage.month}`}
          value={usage.deliveredReplies}
        />
        <Metric
          icon={<Coins size={19} />}
          label="Provider-reported tokens this month"
          value={(
            usage.providerInputTokens + usage.providerOutputTokens
          ).toLocaleString()}
          detail={`${usage.estimatedInputTokens + usage.estimatedOutputTokens} estimated tokens counted separately`}
        />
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
      <ChannelDiagnostics clientId={clientId} channels={data.channels} />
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
      <Panel
        id="support" title="Conversation support"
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
      <AuditLog events={data.audit} />
    </>
  );
}
