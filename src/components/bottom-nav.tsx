import Link from "next/link";
import type { ReactNode } from "react";

export type BottomNavItem = {
  key: string;
  label: string;
  /** Accessible name when the visible label is shortened. */
  ariaLabel?: string;
  icon: ReactNode;
  active?: boolean;
} & ({ href: string; onSelect?: never } | { href?: never; onSelect: () => void });

/**
 * Fixed mobile tab bar. Render it inside an element that is hidden at the
 * breakpoint where the desktop navigation takes over, and give the page
 * content `pb-bottom-nav` so nothing sits behind it.
 */
export function BottomNav({
  items,
  label,
  className = "",
  extra,
}: {
  items: BottomNavItem[];
  label: string;
  className?: string;
  /** Rendered after the items, e.g. a button that opens a dialog. */
  extra?: ReactNode;
}) {
  const count = items.length + (extra ? 1 : 0);
  return (
    <nav
      aria-label={label}
      className={`bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-line bg-panel/95 backdrop-blur supports-[backdrop-filter]:bg-panel/85 ${className}`}
    >
      <ul
        className="mx-auto grid max-w-xl px-1"
        style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      >
        {items.map((item) => (
          <li key={item.key} className="min-w-0">
            {item.href ? (
              <Link
                href={item.href}
                aria-label={item.ariaLabel}
                aria-current={item.active ? "page" : undefined}
                className="bottom-nav-item"
              >
                <BottomNavContent item={item} />
              </Link>
            ) : (
              <button
                type="button"
                aria-label={item.ariaLabel}
                onClick={item.onSelect}
                className="bottom-nav-item"
              >
                <BottomNavContent item={item} />
              </button>
            )}
          </li>
        ))}
        {extra && <li className="min-w-0">{extra}</li>}
      </ul>
    </nav>
  );
}

function BottomNavContent({ item }: { item: BottomNavItem }) {
  return (
    <>
      <span className="bottom-nav-icon" aria-hidden="true">
        {item.icon}
      </span>
      <span className="bottom-nav-label">{item.label}</span>
    </>
  );
}
