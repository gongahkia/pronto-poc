export default function AdminLoading() {
  return (
    <div role="status" aria-live="polite" className="space-y-5">
      <p className="sr-only">Loading the admin console…</p>
      <div aria-hidden="true" className="space-y-5">
        <div className="h-7 w-48 animate-pulse rounded bg-surface-hover" />
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          <div className="h-20 animate-pulse rounded-xl bg-panel sm:h-24" />
          <div className="h-20 animate-pulse rounded-xl bg-panel sm:h-24" />
          <div className="h-20 animate-pulse rounded-xl bg-panel sm:h-24" />
        </div>
        <div className="h-64 animate-pulse rounded-xl bg-panel" />
      </div>
    </div>
  );
}
