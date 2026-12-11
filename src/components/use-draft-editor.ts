"use client";

import { useEffect, useRef, useState } from "react";
import { useConfirmDialog } from "@/components/confirm-dialog";

const checkedClicks = new WeakSet<Event>();

// Small POC safeguard: reload/close warning, in-app navigation confirmation and a save version.
// Browsers only allow their own prompt on reload or tab close (beforeunload); link clicks inside the
// app use Pronto's dialog. Render the returned confirmDialog in the editor.
export function useDraftEditor<T>(initialValue: T, initialVersion: number) {
  const incoming = JSON.stringify(initialValue);
  const [state, setState] = useState({ value: initialValue, baseline: incoming, version: initialVersion,
    serverValue: incoming, serverVersion: initialVersion });
  const dirty = JSON.stringify(state.value) !== state.baseline;
  const [confirm, confirmDialog] = useConfirmDialog();
  const leaving = useRef(false);
  if (state.serverValue !== incoming || state.serverVersion !== initialVersion) {
    setState({ ...state, serverValue: incoming, serverVersion: initialVersion,
      ...(!dirty ? { value: initialValue, baseline: incoming, version: initialVersion }
        : state.baseline === incoming ? { version: initialVersion } : {}) });
  }
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    const navigate = (event: MouseEvent) => {
      if (event.defaultPrevented || checkedClicks.has(event) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const destination = new URL(anchor.href);
      if (destination.pathname === location.pathname && destination.search === location.search) return;
      if (leaving.current) { leaving.current = false; return; }
      checkedClicks.add(event);
      event.preventDefault(); event.stopPropagation();
      void confirm({ title: "Discard unsaved edits?", message: "Leave this page and discard your unsaved edits?",
        confirmLabel: "Discard and leave", cancelLabel: "Keep editing", tone: "danger" }).then(ok => {
        if (!ok) return;
        leaving.current = true;
        anchor.click();
      });
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", navigate, true);
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", navigate, true); };
  }, [dirty, confirm]);
  return { value: state.value, dirty, version: state.version, confirmDialog,
    setValue: (next: T | ((value: T) => T)) => setState(current => ({ ...current, value: typeof next === "function" ? (next as (value: T) => T)(current.value) : next })),
    saved: (version: number) => setState(current => ({ ...current, baseline: JSON.stringify(current.value), version })),
    reset: () => setState({ value: initialValue, baseline: incoming, version: initialVersion, serverValue: incoming, serverVersion: initialVersion }) };
}
