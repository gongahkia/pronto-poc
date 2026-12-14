import { Kanban, LogOut, ShieldCheck } from "lucide-react";
import { AdminTools } from "@/components/admin/admin-tools";
import { AdminBottomNav } from "@/components/admin/admin-bottom-nav";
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
      <a href="#admin-content" className="skip-link">
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-panel/95 px-4 py-2 backdrop-blur sm:px-8 lg:static lg:py-4">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <Link
            href="/admin"
            className="flex min-h-11 items-center text-lg font-semibold tracking-tight lg:text-xl"
          >
            Pronto Admin
          </Link>
          <div className="flex min-w-0 items-center gap-1 text-sm sm:gap-3">
            <AdminTools />
            <Link
              href="/admin/board"
              aria-label="Team board"
              title="Team board"
              className="hidden h-10 w-10 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground lg:inline-flex"
            >
              <Kanban size={20} aria-hidden="true" />
            </Link>
            <Link
              href="/admin/security"
              aria-label="Security"
              title="Security"
              className="hidden h-10 w-10 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground lg:inline-flex"
            >
              <ShieldCheck size={20} aria-hidden="true" />
            </Link>
            <span className="hidden truncate text-muted sm:inline">{actor.name}</span>
            <form action="/api/auth/logout" method="post">
              <input type="hidden" name="next" value="/admin" />
              <button
                type="submit"
                aria-label="Log out"
                title="Log out"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground lg:h-10 lg:w-10"
              >
                <LogOut size={20} aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-7xl px-4 pt-5 pb-bottom-nav sm:px-8 lg:pb-5">
        <main id="admin-content" className="min-w-0 space-y-6">
          {children}
        </main>
      </div>
      <AdminBottomNav />
    </div>
  );
}
