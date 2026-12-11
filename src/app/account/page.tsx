import { customerSimulatorEnabled } from "@/lib/customer-simulator-policy";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function AccountPage() {
  const user = await requireUser();
  if (user.role === "operator" && privatePilotEnabled()) redirect("/admin");
  return <main className="min-h-screen bg-background px-4 py-10 text-foreground">
    <section className="ui-panel mx-auto max-w-xl space-y-4 p-6">
      <h1 className="text-xl font-semibold">Your Pronto account</h1>
      <p className="text-sm">Signed in as {user.email} ({user.role}).</p>
      {customerSimulatorEnabled() && process.env.PRONTO_CUSTOMER_DEMO_ENABLED === "1" && process.env.NODE_ENV !== "production"
        ? <Link href="/demo/customer" className="block text-sm text-accent">Open customer simulator</Link> : null}
      {user.role === "operator" ? <Link href="/account/mfa" className="block text-sm text-accent">Authenticator sign-in</Link> : null}
      <form action="/api/auth/logout" method="post"><button className="ui-button px-4 py-2">Log out</button></form>
      <form action="/api/auth/sessions" method="post"><button className="text-sm text-muted underline">Sign out of all devices</button></form>
    </section>
  </main>;
}
