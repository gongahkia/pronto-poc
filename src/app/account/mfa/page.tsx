import { redirect } from "next/navigation";
import { MfaEnrolment } from "@/components/auth/mfa-enrolment";
import { getMfaEnrolmentUser, getSessionUser } from "@/lib/auth";
import { signedInDestination } from "@/lib/auth-navigation";
import { getMfaState } from "@/lib/mfa";
import { operatorMfaRequired } from "@/lib/mfa-policy";

export const dynamic = "force-dynamic";

// Reachable with the restricted enrolment-only session that operators receive when MFA is required.
export default async function AccountMfaPage() {
  const user = await getMfaEnrolmentUser();
  if (!user) redirect("/login");
  const [state, fullSession] = await Promise.all([getMfaState(user.userId), getSessionUser()]);
  const required = operatorMfaRequired();
  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-subtle px-4 py-10 text-foreground">
      <section className="ui-panel w-full max-w-lg space-y-4 p-6 sm:p-8" aria-labelledby="mfa-setup-heading">
        <h1 id="mfa-setup-heading" className="text-2xl font-semibold">Authenticator sign-in</h1>
        <p className="text-sm">Signed in as {user.email}.</p>
        {!fullSession && required ? (
          <p className="rounded-md border border-warning bg-warning-bg px-3 py-2 text-sm">
            Operator accounts on this deployment must use an authenticator app. Set it up to continue; this
            setup session lasts 15 minutes.
          </p>
        ) : null}
        {state.enabled ? (
          <p className="text-sm text-muted">
            Authenticator is on. {state.recoveryCodesRemaining} unused recovery codes remain.
          </p>
        ) : null}
        <MfaEnrolment enabled={state.enabled} continueTo={signedInDestination(user.role)} />
        <form action="/api/auth/logout" method="post">
          <button className="text-sm text-muted underline">Sign out</button>
        </form>
      </section>
    </main>
  );
}
