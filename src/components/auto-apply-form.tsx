"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";

export function AutoApplyForm({ action, children, className }: {
  action: string;
  children: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    function restoreFilters() {
      window.clearTimeout(timer.current);
      const params = new URLSearchParams(window.location.search);
      for (const field of Array.from(formRef.current?.elements ?? [])) {
        if ((field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && field.name && !field.required) {
          field.value = params.get(field.name) ?? "";
        }
      }
    }
    window.addEventListener("popstate", restoreFilters);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("popstate", restoreFilters);
    };
  }, []);

  function apply(form: HTMLFormElement) {
    window.clearTimeout(timer.current);
    if (!form.checkValidity()) return;
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(form)) {
      if (typeof value === "string" && value.trim()) params.append(key, value.trim());
    }
    const query = params.toString();
    router.replace(query ? `${action}?${query}` : action, { scroll: false });
  }

  return <form ref={formRef} action={action} className={className}
    onChange={event => {
      const { target, currentTarget: form } = event;
      window.clearTimeout(timer.current);
      if (target instanceof HTMLInputElement && ["search", "text"].includes(target.type)) {
        timer.current = window.setTimeout(() => apply(form), 300);
      } else {
        apply(form);
      }
    }}
    onSubmit={event => { event.preventDefault(); apply(event.currentTarget); }}
    onReset={event => {
      event.preventDefault();
      window.clearTimeout(timer.current);
      for (const field of Array.from(event.currentTarget.elements)) {
        if ((field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && field.name) field.value = "";
      }
      router.replace(action, { scroll: false });
    }}>
    {children}
  </form>;
}
