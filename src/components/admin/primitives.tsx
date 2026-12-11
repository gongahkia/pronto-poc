import type { ReactNode } from "react";
export const dateLabel = (date: Date | string | null) =>
  date
    ? new Date(date).toLocaleString("en-SG", {
        timeZone: "Asia/Singapore",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "Not recorded";
export function Panel({
  title,
  children,
  description,
  id,
  actions,
}: {
  title: string;
  children: ReactNode;
  description?: string;
  id?: string;
  actions?: ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-6 ui-panel min-w-0 space-y-4 p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{title}</h2>
          {description && (
            <p className="mt-1 text-sm text-muted">{description}</p>
          )}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
export function Badge({
  children,
  warning = false,
}: {
  children: ReactNode;
  warning?: boolean;
}) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${warning ? "bg-warning-bg text-warning" : "bg-surface text-muted"}`}
    >
      {children}
    </span>
  );
}
export function Metric({
  label,
  shortLabel,
  value,
  detail,
  icon,
}: {
  label: string;
  /** Shown instead of label on phones, where three metrics share a row. */
  shortLabel?: string;
  value: ReactNode;
  detail?: string;
  icon?: ReactNode;
}) {
  return (
    <div className="ui-panel h-full p-3 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-xs text-muted sm:text-sm">
          {shortLabel ? (
            <>
              <span className="sm:hidden">{shortLabel}</span>
              <span className="hidden sm:inline">{label}</span>
            </>
          ) : (
            label
          )}
        </p>
        {icon && (
          <span
            aria-hidden="true"
            className="rounded-lg bg-surface p-2 text-accent"
          >
            {icon}
          </span>
        )}
      </div>
      <p className="mt-1 text-xl font-semibold sm:mt-2 sm:text-2xl">{value}</p>
      {detail && <p className="mt-2 text-xs text-muted">{detail}</p>}
    </div>
  );
}
