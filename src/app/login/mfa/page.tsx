import { redirect } from "next/navigation";
import { readMfaChallenge } from "@/lib/auth";
import { safeReturnTo } from "@/lib/auth-navigation";

export const dynamic = "force-dynamic";

export default async function LoginMfaPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const params = await searchParams;
  const returnTo = safeReturnTo(params.next);
  if (!await readMfaChallenge()) redirect(returnTo ? `/login?error=expired&next=${encodeURIComponent(returnTo)}` : "/login?error=expired");
  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-subtle px-4 py-10 text-foreground">
      <section className="ui-panel w-full max-w-md p-6 sm:p-8" aria-labelledby="mfa-heading">
        <h1 id="mfa-heading" className="mb-2 text-2xl font-semibold">Authenticator code</h1>
        <p className="mb-6 text-sm text-muted">
          Enter the 6-digit code from your authenticator app. If you lost it, enter one unused recovery code instead.
        </p>
        {params.error ? (
          <p className="mb-4 rounded-md border border-danger/25 bg-danger-bg px-3 py-2 text-sm text-danger">
            That code did not work. Codes change every 30 seconds and each one works once.
          </p>
        ) : null}
        <form action="/api/auth/mfa/verify" method="post" className="space-y-4">
          {returnTo ? <input type="hidden" name="next" value={returnTo} /> : null}
          <label className="block text-sm font-medium">
            Code
            <input
              name="code"
              autoComplete="one-time-code"
              autoFocus
              required
              maxLength={32}
              className="mt-1 w-full rounded-md border border-line px-3 py-2 font-mono tracking-widest outline-none focus:border-accent"
              placeholder="123456"
            />
          </label>
          <button className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark">
            Verify
          </button>
        </form>
        <p className="mt-4 text-xs text-muted">This step expires 5 minutes after your password was accepted.</p>
      </section>
    </main>
  );
}
