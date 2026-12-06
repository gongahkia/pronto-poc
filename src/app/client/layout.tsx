import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getSessionUser } from "@/lib/auth";
import { query } from "@/lib/db";

export async function generateMetadata(): Promise<Metadata> {
  const environment = process.env.PRONTO_ENVIRONMENT;
  if (environment === "staging") return { title: "Pronto (pre-prod)" };
  if (environment !== "production") return {};

  const user = await getSessionUser();
  if (user?.role !== "client" || !user.clientId) return { title: "Pronto" };

  const { rows } = await query<{ name: string }>(
    "select name from clients where id = $1",
    [user.clientId],
  );
  const name = rows[0]?.name.trim();
  return { title: name ? `Pronto (${name})` : "Pronto" };
}

export default function ClientLayout({ children }: { children: ReactNode }) {
  return children;
}
