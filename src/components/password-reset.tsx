"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export function PasswordReset() {
  const token = useRef("");
  const router = useRouter();
  const [linkMissing, setLinkMissing] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => {
    const capture = () => {
      const candidate = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (candidate) {
        token.current = candidate;
        window.history.replaceState(null, "", window.location.pathname);
      }
      setLinkMissing(!token.current);
    };
    capture();
    window.addEventListener("hashchange", capture);
    return () => window.removeEventListener("hashchange", capture);
  }, []);
  const field = "mt-1 w-full rounded-md border border-line px-3 py-2 outline-none focus:border-accent";
  return <main className="flex min-h-screen items-center justify-center bg-surface-subtle px-4 py-10 text-foreground">
    <section className="ui-panel w-full max-w-md p-6 sm:p-8" aria-labelledby="reset-heading">
      <h1 id="reset-heading" className="mb-3 text-2xl font-semibold">Set a new password</h1>
      {linkMissing ? <p role="alert">This page needs a reset link. Ask your Pronto contact for a new one, then open it from their message.</p> : <>
        <p className="mb-6 text-sm text-muted">Enter the email you sign in with and choose a new password. You’ll be signed out on every device.</p>
        <form className="space-y-4" onSubmit={async event => {
          event.preventDefault(); setBusy(true); setError("");
          const form = new FormData(event.currentTarget);
          try {
            const response = await fetch("/api/auth/password-reset", { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ token: token.current, email: form.get("email"), password: form.get("password") }) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error);
            router.replace(`${result.next}?next=/client/home&reset=done`);
          } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to set your password. Try again."); setBusy(false); }
        }}>
          <label className="block text-sm font-medium">Email<input className={field} name="email" type="email" autoComplete="username" required /></label>
          <label className="block text-sm font-medium">New password (12–128 characters)<input className={field} name="password" type="password" minLength={12} maxLength={128} autoComplete="new-password" required /></label>
          {error && <p role="alert" className="rounded-md border border-danger/25 bg-danger-bg px-3 py-2 text-sm text-danger">{error}</p>}
          <button className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark disabled:opacity-50" disabled={busy}>{busy ? "Saving…" : "Set new password"}</button>
        </form></>}
    </section>
  </main>;
}
