import { LogOut, ShieldCheck } from "lucide-react";
import { AdminTools } from "@/components/admin/admin-tools";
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
            Pronto Admin
          </Link>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <AdminTools />
            <Link
              href="/admin/security"
              aria-label="Security"
              title="Security"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground"
            >
              <ShieldCheck size={20} aria-hidden="true" />
            </Link>
            <span className="text-muted">{actor.name}</span>
            <form action="/api/auth/logout" method="post">
              <input type="hidden" name="next" value="/admin" />
              <button
                type="submit"
                aria-label="Log out"
                title="Log out"
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground"
              >
                <LogOut size={20} aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-8">
        <main className="space-y-6">{children}</main>
      </div>
    </div>
  );
}
