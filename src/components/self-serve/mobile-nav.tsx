"use client";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Ellipsis, X, type LucideIcon } from "lucide-react";
import { BottomNav } from "@/components/bottom-nav";

export type MobileNavItem = {
  href: string;
  label: string;
  /** Short label for the tab bar. */
  tabLabel?: string;
  Icon: LucideIcon;
};

/**
 * Self-serve tab bar for phones. Up to five destinations fit; past that the
 * first four stay as tabs and the rest move into a "More" sheet.
 */
export function SelfServeMobileNav({
  items,
  extra,
}: {
  items: MobileNavItem[];
  /** Extra link shown at the top of the "More" sheet, e.g. setup. */
  extra?: { href: string; label: string } | null;
}) {
  const path = usePathname() ?? "";
  const sheet = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  const overflow = items.length > 5 || Boolean(extra);
  const tabs = overflow ? items.slice(0, 4) : items;
  const more = overflow ? items.slice(4) : [];
  const moreActive = more.some((item) => path.startsWith(item.href));
  useEffect(() => {
    if (sheet.current?.open) sheet.current.close();
  }, [path]);
  return (
    <>
      <BottomNav
        label="Workspace tabs"
        className="ss-bottom-nav"
        items={tabs.map(({ href, label, tabLabel, Icon }) => ({
          key: href,
          href,
          label: tabLabel ?? label,
          ariaLabel: tabLabel ? label : undefined,
          icon: <Icon size={22} />,
          active: path.startsWith(href),
        }))}
        extra={
          overflow ? (
            <button
              type="button"
              className="bottom-nav-item"
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-current={moreActive && !open ? "page" : undefined}
              onClick={() => {
                sheet.current?.showModal();
                setOpen(true);
              }}
            >
              <span className="bottom-nav-icon" aria-hidden="true">
                <Ellipsis size={22} />
              </span>
              <span className="bottom-nav-label">More</span>
            </button>
          ) : undefined
        }
      />
      {overflow && (
        <dialog
          ref={sheet}
          aria-labelledby={title}
          className="ss-sheet"
          onClose={() => setOpen(false)}
          onClick={(event) => {
            if (event.target === event.currentTarget) sheet.current?.close();
          }}
        >
          <div className="ss-sheet-header">
            <h2 id={title}>More</h2>
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => sheet.current?.close()}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <nav aria-label="More workspace pages">
            {extra && (
              <Link className="ss-sheet-primary" href={extra.href}>
                {extra.label}
              </Link>
            )}
            {more.map(({ href, label, Icon }) => (
              <Link
                key={href}
                href={href}
                aria-current={path.startsWith(href) ? "page" : undefined}
              >
                <Icon size={19} aria-hidden="true" />
                {label}
              </Link>
            ))}
          </nav>
        </dialog>
      )}
    </>
  );
}
