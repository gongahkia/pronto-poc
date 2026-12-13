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
      <Link href="/admin#businesses" className="tap-target text-sm text-accent">
        ← All businesses
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold">{business.name}</h1>
          <p className="mt-1 break-all text-sm text-muted">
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
      <div className="grid grid-cols-2 gap-2 sm:gap-4 lg:grid-cols-4">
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
          <dl className="divide-y divide-line border-y border-line text-sm">
            <div className="flex justify-between gap-3 py-2 text-xs font-medium text-muted">
              <dt>Model</dt>
              <dd>Calls</dd>
            </div>
            {usage.models.map((model) => (
              <div
                key={`${model.provider}/${model.model}`}
                className="flex justify-between gap-3 py-2"
              >
                <dt className="min-w-0 break-words">
                  {model.provider} · {model.model}
                </dt>
                <dd className="shrink-0 tabular-nums">
                  {model.calls.toLocaleString()}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted">
            {usage.providerReportedCalls} measured calls ·{" "}
            {usage.estimatedCalls} estimated calls
          </p>
          {usage.breakdown.map((row) => (
            <div
              key={row.purpose}
              className="flex flex-col gap-0.5 border-b border-line py-2 text-sm sm:flex-row sm:justify-between sm:gap-3"
            >
              <span>{row.purpose}</span>
              <span className="text-muted tabular-nums sm:text-foreground">
                {row.calls} calls · {row.inputTokens.toLocaleString()} in /{" "}
                {row.outputTokens.toLocaleString()} out
              </span>
            </div>
          ))}
        </Panel>
      </section>
      <Panel
        id="conversation-log"
        title="Export conversation log"
        description="Downloads this business’s conversations as anonymised Markdown to paste into ChatGPT, Codex or Claude for analysis. Customer names, handles, emails and phone numbers are replaced. The reason is audited."
      >
        <form
          method="post"
          action={`/api/operator/clients/${clientId}/conversation-log`}
          className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
        >
          <label className="text-sm">
            Reason
            <input
              name="reason"
              required
              minLength={10}
              maxLength={500}
              placeholder="e.g. Monthly outcome and pricing review"
              className="mt-1 block w-full rounded border border-line p-2"
            />
          </label>
          <label className="text-sm">
            Period
            <select
              name="days"
              defaultValue="30"
              className="mt-1 block rounded border border-line p-2"
            >
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
            </select>
          </label>
          <button className="ui-button px-4 py-2 text-sm">Download .md</button>
        </form>
      </Panel>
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
