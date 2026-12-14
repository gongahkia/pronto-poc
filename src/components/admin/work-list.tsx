import Link from "next/link";
import type { ConsoleWork } from "@/lib/operator-console";
import { Badge, dateLabel } from "./primitives";
import { SupportReader } from "./support-reader";
import { ActionForm } from "./action-form";

const STOPPED = ["failed", "dead", "uncertain"];
// Matches dismissStoppedWork: uncertain replies are reconciled, not dismissed.
const DISMISSABLE: Record<string, string[]> = {
  inbound: ["dead"],
  outbound: ["failed", "dead"],
  staff: ["failed", "uncertain", "dead"],
};
export function WorkList({
  items,
  scoped = false,
}: {
  items: ConsoleWork[];
  scoped?: boolean;
}) {
  return (
    <div className="space-y-3">
      {items.map((item) => (
        <article
          id={`work-${item.id}`}
          key={`${item.kind}-${item.id}`}
          className="scroll-mt-6 rounded-lg border border-line p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              {!scoped && (
                <Link
                  className="tap-target font-medium text-accent"
                  href={`/admin/businesses/${item.client_id}#work-${item.id}`}
                >
                  {item.client_name}
                </Link>
              )}
              <p className="text-sm">
                {item.kind === "inbound"
                  ? "Incoming message"
                  : item.kind === "outbound"
                    ? "Reply delivery"
                    : item.kind === "staff"
                      ? "Staff alert"
                      : "Knowledge upload"}{" "}
                ·{" "}
                <Badge
                  warning={["failed", "dead", "uncertain"].includes(
                    item.status,
                  )}
                >
                  {item.status}
                </Badge>
              </p>
              <p className="mt-1 text-xs text-muted">
                {dateLabel(item.created_at)}
              </p>
              {STOPPED.includes(item.status) && item.detail && (
                <p className="mt-1 text-sm">{item.detail}</p>
              )}
            </div>
            <div className="flex flex-wrap items-start gap-2">
              {item.kind === "staff" &&
                ["dead", "uncertain"].includes(item.status) && (
                  <ActionForm
                    endpoint="/api/operator/console"
                    json
                    values={{
                      action: "retry_staff",
                      clientId: item.client_id,
                      id: item.id,
                    }}
                    label="Retry alert"
                  >
                    <input
                      name="note"
                      required
                      maxLength={500}
                      aria-label="What you checked"
                      placeholder="What you checked or fixed"
                      className="ui-input w-64 text-sm"
                    />
                  </ActionForm>
                )}
              {item.kind === "inbound" && item.status === "dead" ? (
                <ActionForm
                  endpoint={`/api/operator/inbound-jobs/${item.id}/retry`}
                  values={{ clientId: item.client_id }}
                  label="Retry message"
                  confirm="Requeue this message through the current delivery checks?"
                />
              ) : item.kind === "source" && item.status === "failed" ? (
                <ActionForm
                  endpoint="/api/operator/console"
                  json
                  values={{
                    action: "retry_source",
                    clientId: item.client_id,
                    id: item.id,
                  }}
                  label="Retry upload"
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
                  confirm="Retry this delivery through the current delivery checks?"
                />
              ) : item.kind === "outbound" && item.status === "uncertain" ? (
                <div className="flex flex-wrap gap-2">
                  <ActionForm
                    endpoint="/api/operator/console"
                    json
                    values={{
                      action: "resolve_uncertain",
                      resolution: "sent",
                      clientId: item.client_id,
                      id: item.id,
                    }}
                    label="Mark arrived"
                    confirm="Confirm you can see this reply in the native messaging app?"
                  />
                  <ActionForm
                    endpoint="/api/operator/console"
                    json
                    values={{
                      action: "resolve_uncertain",
                      resolution: "dead",
                      clientId: item.client_id,
                      id: item.id,
                    }}
                    label="Mark not delivered"
                    confirm="Confirm this reply did not arrive? It will not be resent; the business must reply in the native app."
                    confirmTone="danger"
                  />
                </div>
              ) : null}
              {DISMISSABLE[item.kind]?.includes(item.status) && (
                <ActionForm
                  endpoint="/api/operator/console"
                  json
                  values={{
                    action: "dismiss",
                    kind: item.kind,
                    clientId: item.client_id,
                    id: item.id,
                  }}
                  label="Dismiss"
                  confirm="It stops counting as stopped work. Nothing is resent."
                />
              )}
            </div>
          </div>
          {item.status === "uncertain" && (
            <p className="mt-2 text-xs text-muted">
              May already be delivered. Check the native app before recovery.
            </p>
          )}
          {scoped && item.conversation_id && (
            <details className="mt-3">
              <summary className="tap-target cursor-pointer text-sm text-accent">
                Conversation support
              </summary>
              <SupportReader
                clientId={item.client_id}
                conversationId={item.conversation_id}
              />
            </details>
          )}
        </article>
      ))}
    </div>
  );
}
