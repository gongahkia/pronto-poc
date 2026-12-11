"use client";

import { useCallback, useId, useRef, useState, type ReactNode } from "react";

// In-app replacement for window.confirm(). Renders a modal <dialog> in Pronto's own styling.
//   const [confirm, confirmDialog] = useConfirmDialog();
//   if (!(await confirm({ message: "Remove this source?", confirmLabel: "Remove", tone: "danger" }))) return;
//   ...and render {confirmDialog} somewhere in the component.

export type ConfirmOptions = {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
};

export function useConfirmDialog(): [(options: ConfirmOptions | string) => Promise<boolean>, ReactNode] {
  const dialog = useRef<HTMLDialogElement>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const titleId = useId();
  const messageId = useId();

  const settle = useCallback((value: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    const el = dialog.current;
    if (el?.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
    }
    resolve?.(value);
  }, []);

  const confirm = useCallback((input: ConfirmOptions | string) => {
    resolver.current?.(false);
    setOptions(typeof input === "string" ? { message: input } : input);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      // Open after React has rendered the new message into the dialog.
      requestAnimationFrame(() => {
        const el = dialog.current;
        if (!el || el.open) return;
        if (typeof el.showModal === "function") el.showModal();
        else el.setAttribute("open", "");
      });
    });
  }, []);

  const danger = options?.tone === "danger";
  const element = (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      data-confirm-dialog=""
      onCancel={(event) => { event.preventDefault(); settle(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) settle(false); }}
      className="fixed inset-0 m-auto w-[calc(100%_-_2rem)] max-w-md rounded-xl border border-line bg-panel p-0 text-foreground shadow-2xl backdrop:bg-black/35"
    >
      <div className="space-y-2 px-5 pt-5">
        <h2 id={titleId} className="text-base font-semibold">{options?.title ?? "Please confirm"}</h2>
        <p id={messageId} className="text-sm text-muted">{options?.message}</p>
      </div>
      <div className="flex justify-end gap-2 px-5 pb-5 pt-5">
        <button type="button" className="ui-button px-4 py-2 text-sm" onClick={() => settle(false)}>
          {options?.cancelLabel ?? "Cancel"}
        </button>
        <button
          type="button"
          autoFocus
          onClick={() => settle(true)}
          className={`rounded-lg px-4 py-2 text-sm font-medium text-white ${danger ? "bg-danger hover:opacity-90" : "bg-accent hover:opacity-90"}`}
        >
          {options?.confirmLabel ?? "Confirm"}
        </button>
      </div>
    </dialog>
  );
  return [confirm, element];
}
