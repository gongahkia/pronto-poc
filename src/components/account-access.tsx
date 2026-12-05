import Link from "next/link";
import type { SessionUser } from "@/lib/auth";

export function AccountAccess({ user, reason, clientApp = false }: { user: SessionUser; reason: string; clientApp?: boolean }) {
  const message = clientApp
    ? "Sign in with a business account to open the client app."
    : reason === "membership"
    ? "This account has no business membership. Ask an administrator to assign the correct business."
    : reason === "permission"
      ? "This business account does not have permission to review or respond to conversations. Ask your business administrator for access."
      : reason === "operator-role"
        ? "This action requires a Pronto operator account. Business accounts cannot use administrative APIs."
        : "The business inbox requires a business staff account with conversation access. A Pronto operator account does not grant business-owner access.";
  return <main className="min-h-screen bg-background px-4 py-10 text-foreground">
    <section className="ui-panel mx-auto max-w-xl space-y-4 p-6">
      <h1 className="text-xl font-semibold">{clientApp ? "Client app" : "Business inbox access"}</h1>
      <p className="text-sm text-muted">{message}</p>
      <p className="text-sm">Signed in as {user.email} ({user.role}).</p>
      <form action="/api/auth/logout" method="post">
        <input type="hidden" name="next" value={clientApp ? "/client" : "/client/inbox"}/>
        <button className="ui-primary-button px-4 py-2">Sign out and switch account</button>
      </form>
      <p className="text-xs text-muted">{clientApp ? "Open the client app in a private window to keep your admin session signed in." : "Tabs in the same browser profile share this sign-in. Use a separate browser profile or private window to keep operator and business sessions separate."}</p>
      <Link href={clientApp ? "/admin" : "/account"} className="inline-block text-sm text-accent">{clientApp ? "Back to Admin" : "Account details"}</Link>
    </section>
  </main>;
}
