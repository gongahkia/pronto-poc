"use client";

import { useEffect, useRef } from "react";

export function DemoWorkspaceEntry({
  destination,
  error,
  signedOut,
}: {
  destination: string;
  error?: string;
  signedOut: boolean;
}) {
  const form = useRef<HTMLFormElement>(null);
  const started = useRef(false);
  const autoStart = !error && !signedOut;

  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    form.current?.requestSubmit();
  }, [autoStart]);

  const button = (
    <button className="ui-button px-4 py-2 text-sm">
      {error ? "Try again" : "Open workspace"}
    </button>
  );

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-subtle px-4 text-foreground">
      <form ref={form} action="/api/auth/guest" method="post" className="space-y-4 text-center">
        <input type="hidden" name="next" value={destination} />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {!error && signedOut && <p role="status" className="text-sm text-muted">Signed out.</p>}
        {autoStart ? (
          <>
            <p role="status" className="text-sm text-muted">Opening workspace…</p>
            <noscript>{button}</noscript>
          </>
        ) : button}
      </form>
    </main>
  );
}
