"use client";
import { useState, type FormEvent } from "react";

type Setup = { manualKey: string; otpauthUri: string };

async function post(body: Record<string, string>) {
  const response = await fetch("/api/auth/mfa/enrol", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Request failed. Retry shortly.");
  return result;
}

const input = "w-full rounded-md border border-line bg-input px-3 py-2 font-mono tracking-widest outline-none focus:border-accent";

/** Authenticator setup: server-generated key shown as an otpauth link and manual key, then one-time recovery codes. */
export function MfaEnrolment({ enabled, continueTo }: { enabled: boolean; continueTo?: string }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [next, setNext] = useState(continueTo ?? "/admin");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);

  async function run(event: FormEvent<HTMLFormElement>, body: (data: FormData) => Record<string, string>,
    done: (result: Record<string, unknown>) => void) {
    event.preventDefault();
    const form = event.currentTarget;
    setPending(true); setError("");
    try { done(await post(body(new FormData(form)))); form.reset(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Request failed."); }
    finally { setPending(false); }
  }

  if (codes) return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Save these one-time recovery codes now. They will not be shown again.</p>
      <p className="text-sm text-muted">Each code signs you in once if you lose your authenticator. Keep them in your password manager, not in chat or email.</p>
      <ul className="grid grid-cols-2 gap-2 rounded-md border border-line bg-surface p-3 font-mono text-sm" aria-label="Recovery codes">
        {codes.map((code) => <li key={code}>{code}</li>)}
      </ul>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="ui-button px-4 py-2 text-sm" onClick={async () => {
          try { await navigator.clipboard.writeText(codes.join("\n")); setCopied(true); } catch { setCopied(false); }
        }}>{copied ? "Copied" : "Copy codes"}</button>
        <a className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark" href={next}>
          I saved them — continue
        </a>
      </div>
    </div>
  );

  if (setup) return (
    <form className="space-y-3" onSubmit={(event) => run(event, (data) => ({ action: "confirm", code: String(data.get("code") ?? "") }),
      (result) => { setCodes(result.recoveryCodes as string[]); if (typeof result.next === "string") setNext(result.next); setSetup(null); })}>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>In your authenticator app (1Password, Google Authenticator, Authy…) add an account manually, or on a phone tap <a className="text-accent underline" href={setup.otpauthUri}>open in authenticator app</a>.</li>
        <li>Enter this setup key (time-based, 6 digits, 30 seconds):
          <code className="mt-1 block select-all break-all rounded-md border border-line bg-surface px-3 py-2 font-mono text-base">{setup.manualKey}</code>
        </li>
        <li>Enter the 6-digit code the app now shows.</li>
      </ol>
      <details className="text-xs text-muted">
        <summary className="cursor-pointer">Show full setup link</summary>
        <code className="mt-1 block select-all break-all">{setup.otpauthUri}</code>
      </details>
      <label className="block text-sm font-medium">Authenticator code
        <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required className={`mt-1 ${input}`} />
      </label>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <button disabled={pending} className="ui-button px-4 py-2 text-sm disabled:opacity-50">{pending ? "Checking…" : "Confirm and show recovery codes"}</button>
    </form>
  );

  return (
    <div className="space-y-5">
      <form className="space-y-3" onSubmit={(event) => run(event, (data) => ({ action: "start", code: String(data.get("code") ?? "") }),
        (result) => setSetup(result as Setup))}>
        {enabled && <label className="block text-sm font-medium">Current authenticator or recovery code
          <input name="code" autoComplete="one-time-code" required className={`mt-1 ${input}`} />
        </label>}
        <button disabled={pending} className="ui-button px-4 py-2 text-sm disabled:opacity-50">
          {enabled ? "Replace authenticator" : "Set up authenticator"}
        </button>
      </form>
      {enabled && <form className="space-y-3" onSubmit={(event) => run(event, (data) => ({ action: "regenerate_codes", code: String(data.get("code") ?? "") }),
        (result) => setCodes(result.recoveryCodes as string[]))}>
        <label className="block text-sm font-medium">Current authenticator code
          <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required className={`mt-1 ${input}`} />
        </label>
        <button disabled={pending} className="ui-button px-4 py-2 text-sm disabled:opacity-50">Generate new recovery codes</button>
      </form>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
