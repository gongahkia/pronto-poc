import Link from "next/link";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { consoleAttention } from "@/lib/operator-console";
import { Panel, Badge, dateLabel } from "@/components/admin/primitives";
import { ActionForm } from "@/components/admin/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
export default async function AttentionPage() {
  const actor = await requireConsoleOperator();
  const items = await consoleAttention(actor);
  return (
    <>
      <AutoRefresh />
      <h1 className="text-2xl font-semibold">Needs attention</h1>
      <Panel
        title="Stopped work"
        description="Latest 100 failures. An uncertain send may have reached the recipient; reconcile it in the native app and use the operator runbook before any replay."
      >
        {items.length === 0 && (
          <p className="text-sm text-muted">No stopped work recorded.</p>
        )}
        {items.map((item) => (
          <article
            key={`${item.kind}-${item.id}`}
            className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-line p-4"
          >
            <div className="min-w-0">
              <Link
                className="font-medium text-accent"
                href={`/admin/businesses/${item.client_id}`}
              >
                {item.client_name}
              </Link>
              <p className="my-2 text-sm">
                {item.kind} · <Badge warning>{item.status}</Badge>
              </p>
              <p className="break-all font-mono text-xs text-muted">
                {item.id}
              </p>
              <p className="mt-1 text-xs text-muted">
                {dateLabel(item.created_at)}
              </p>
            </div>
            {item.kind === "inbound" ? (
              <ActionForm
                endpoint={`/api/operator/inbound-jobs/${item.id}/retry`}
                values={{ clientId: item.client_id }}
                label="Requeue inbound"
                confirm="Requeue this job? The current business settings and delivery gates still apply."
              />
            ) : item.kind === "source" ? (
              <ActionForm
                endpoint="/api/operator/console"
                json
                values={{
                  action: "retry_source",
                  clientId: item.client_id,
                  id: item.id,
                }}
                label="Retry source"
              />
            ) : item.kind === "outbound" && item.status === "failed" ? (
              <ActionForm
                endpoint="/api/operator/console"
                json
                values={{
                  action: "retry_outbound",
                  clientId: item.client_id,
                  id: item.id,
                }}
                label="Retry delivery"
                confirm="Retry this failed delivery through the current delivery checks?"
              />
            ) : (
              <p className="max-w-xs text-xs text-muted">
                Reconcile with the business before using the authenticated CLI
                recovery procedure.
              </p>
            )}
          </article>
        ))}
      </Panel>
    </>
  );
}
