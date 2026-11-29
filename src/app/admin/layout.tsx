import Link from "next/link";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Pronto administration",
  robots: { index: false, follow: false },
};
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const actor = await requireConsoleOperator();
  return (
    <div className="min-h-screen bg-surface text-foreground">
      <header className="border-b border-line bg-panel px-4 py-4 sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <Link href="/admin" className="text-xl font-semibold tracking-tight">
            pronto{" "}
            <span className="ml-2 text-xs font-normal uppercase tracking-widest text-muted">
              Admin
            </span>
          </Link>
          <div className="flex items-center gap-4 text-sm">
            <span className="text-muted">{actor.name}</span>
            <Link href="/account" className="text-accent">
              Account
            </Link>
            <form action="/api/auth/logout" method="post">
              <button className="underline">Log out</button>
            </form>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-8">
        <nav
          aria-label="Administration"
          className="mb-7 flex flex-wrap gap-2 text-sm"
        >
          {[
            ["/admin", "Businesses"],
            ["/admin/attention", "Needs attention"],
            ["/admin/operators", "Pronto team"],
          ].map(([href, label]) => (
            <Link
              key={href}
              href={href}
              className="rounded-lg border border-line bg-panel px-4 py-2 hover:bg-surface-hover"
            >
              {label}
            </Link>
          ))}
        </nav>
        <main className="space-y-6">{children}</main>
        <footer className="mt-10 border-t border-line py-4 text-xs text-muted">
          Private pilot administration · Times shown in Singapore time ·
          Operational views exclude message content
        </footer>
      </div>
    </div>
  );
}
