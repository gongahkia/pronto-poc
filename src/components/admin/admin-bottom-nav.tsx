"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  Building2,
  LayoutDashboard,
  Kanban,
  ListChecks,
  Search,
  ShieldCheck,
} from "lucide-react";
import { BottomNav } from "@/components/bottom-nav";
import { OPEN_ADMIN_SEARCH } from "./admin-tools";

type Section = "overview" | "businesses" | "work" | "board" | "security";

function sectionFor(pathname: string, hash: string): Section {
  if (pathname.startsWith("/admin/businesses")) return "businesses";
  if (pathname.startsWith("/admin/security")) return "security";
  if (pathname.startsWith("/admin/board")) return "board";
  if (hash === "#businesses") return "businesses";
  if (["#work", "#queued", "#stopped"].includes(hash)) return "work";
  return "overview";
}

export function AdminBottomNav() {
  const pathname = usePathname() ?? "";
  const [hash, setHash] = useState("");
  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, [pathname]);
  const active = sectionFor(pathname, hash);
  return (
    <div
      className="lg:hidden"
      // Client-side navigation to an in-page anchor fires no hashchange.
      onClickCapture={(event) => {
        const link = (event.target as Element).closest("a");
        if (link) setHash(new URL(link.href).hash);
      }}
    >
      <BottomNav
        label="Admin"
        items={[
          {
            key: "overview",
            href: "/admin",
            label: "Overview",
            icon: <LayoutDashboard size={22} />,
            active: active === "overview",
          },
          {
            key: "businesses",
            href: "/admin#businesses",
            label: "Businesses",
            icon: <Building2 size={22} />,
            active: active === "businesses",
          },
          {
            key: "work",
            href: "/admin#work",
            label: "Work",
            icon: <ListChecks size={22} />,
            active: active === "work",
          },
          {
            key: "board",
            href: "/admin/board",
            label: "Board",
            icon: <Kanban size={22} />,
            active: active === "board",
          },
          {
            key: "search",
            label: "Search",
            ariaLabel: "Search commands and businesses",
            icon: <Search size={22} />,
            onSelect: () => window.dispatchEvent(new Event(OPEN_ADMIN_SEARCH)),
          },
          {
            key: "security",
            href: "/admin/security",
            label: "Security",
            icon: <ShieldCheck size={22} />,
            active: active === "security",
          },
        ]}
      />
    </div>
  );
}
