import {demoBusinessScope} from "@/lib/demo-business";
import { getSessionUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { safeReturnTo, signedInDestination } from "@/lib/auth-navigation";
import {guestAccessEnabled} from '@/lib/guest-policy';
import { privatePilotEnabled } from "@/lib/pilot-policy";


export const dynamic='force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string; signedOut?: string; reset?: string }>;
}) {
  const params = await searchParams;
  const returnTo = safeReturnTo(params.next);
  const adminLogin = Boolean(returnTo?.startsWith("/admin") || (!returnTo && privatePilotEnabled()));
  const user = await getSessionUser();
  if(guestAccessEnabled() && (!user || user.role==='client' && user.clientId===demoBusinessScope().clientId)) redirect('/demo');
  if (user) {
    redirect(signedInDestination(user.role, returnTo));
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-subtle px-4 py-10 text-foreground">
      <section className="ui-panel w-full max-w-md p-6 sm:p-8" aria-labelledby="sign-in-heading">
        <h1 id="sign-in-heading" className="mb-6 text-2xl font-semibold">
          {adminLogin ? "Pronto Admin" : "Pronto"}
        </h1>
        {params.error ? (
          <p className="mb-4 rounded-md border border-danger/25 bg-danger-bg px-3 py-2 text-sm text-danger">
            {params.error === "expired" ? "Your sign-in step expired. Sign in again." : "Invalid email or password."}
          </p>
        ) : null}
        {params.signedOut === "all" ? (
          <p role="status" className="mb-4 rounded-md border border-line px-3 py-2 text-sm">
            You were signed out of all devices.
          </p>
        ) : null}
        {params.reset === "done" && !params.error ? (
          <p role="status" className="mb-4 rounded-md border border-line px-3 py-2 text-sm">
            Password changed. Sign in with your new password.
          </p>
        ) : null}
        <form action="/api/auth/login" method="post" className="space-y-4">
          {returnTo ? <input type="hidden" name="next" value={returnTo} /> : null}
          <label className="block text-sm font-medium">
            Email
            <input
              name="email"
              type="email"
              autoComplete="username"
              required
              className="mt-1 w-full rounded-md border border-line px-3 py-2 outline-none focus:border-accent"
              placeholder="you@example.com"
            />
          </label>
          <label className="block text-sm font-medium">
            Password
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              className="mt-1 w-full rounded-md border border-line px-3 py-2 outline-none focus:border-accent"
              placeholder="Password"
            />
          </label>
          <button className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark">
            Sign in
          </button>
        </form>
        {privatePilotEnabled() && !returnTo?.startsWith("/admin") ? (
          <p className="mt-4 text-sm text-muted">Forgot your password? Ask your Pronto contact for a reset link.</p>
        ) : null}
      </section>
    </main>
  );
}
