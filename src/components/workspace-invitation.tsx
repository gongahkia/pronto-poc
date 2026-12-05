"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export function WorkspaceInvitation() {
  const token = useRef("");
  const router = useRouter();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => {
    const capture = () => {
      const candidate = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (candidate) {
        token.current = candidate;
        window.history.replaceState(null, "", window.location.pathname);
      }
    };
    capture();
    window.addEventListener("hashchange", capture);
    return () => window.removeEventListener("hashchange", capture);
  }, []);
  return <main className="mx-auto max-w-md px-6 py-16"><h1 className="text-2xl font-semibold">Join your Pronto workspace</h1>
    <p className="my-4">Use the email your invitation was sent to and choose a password.</p>
    <form className="grid gap-4" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError("");
      const form = new FormData(event.currentTarget);
      try {
        const response = await fetch("/api/auth/invitation", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: token.current, email: form.get("email"), password: form.get("password") }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        router.replace("/client/setup?welcome=1");
      } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to join. Try again."); }
      finally { setBusy(false); }
    }}>
      <label>Email<input className="mt-1 block w-full rounded border p-2" name="email" type="email" autoComplete="username" required /></label>
      <label>Password (12–128 characters)<input className="mt-1 block w-full rounded border p-2" name="password" type="password" minLength={12} maxLength={128} autoComplete="new-password" required /></label>
      {error && <p role="alert">{error}</p>}
      <p>Invitations expire after 48 hours and can be used once.</p>
      <button className="ui-button p-3" disabled={busy}>{busy ? "Joining…" : "Join workspace"}</button>
    </form></main>;
}
