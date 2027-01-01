"use client";
import { useState, type ReactNode, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useConfirmDialog } from "@/components/confirm-dialog";
export function ActionForm({
  endpoint,
  values = {},
  json = false,
  label,
  children,
  confirm,
  confirmTone = "default",
  redirectCreated = false,
  disabled = false,
  linkName = "invitation",
  linkNote = "Private invitation. Share only with the named owner; expires in 48 hours.",
}: {
  endpoint: string;
  values?: Record<string, string | number | boolean>;
  json?: boolean;
  label: string;
  children?: ReactNode;
  confirm?: string;
  confirmTone?: "default" | "danger";
  redirectCreated?: boolean;
  disabled?: boolean;
  /** What a one-time link in the result is called, and the advice shown with it. */
  linkName?: string;
  linkNote?: string;
}) {
  const router = useRouter();
  const [askConfirm, confirmDialog] = useConfirmDialog();
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState(""),
    [invitation, setInvitation] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (confirm && !(await askConfirm({ title: label, message: confirm, confirmLabel: label, tone: confirmTone })))
      return;
    const data = new FormData(form);
    for (const [key, value] of Object.entries(values))
      data.set(key, String(value));
    setPending(true);
    setMessage("");
    setInvitation("");
    try {
      const payload = { ...Object.fromEntries(data), ...values };
      for (const key of ["dailyCallLimit", "dailyTokenLimit"])
        if (key in payload) payload[key] = Number(payload[key]);
      const response = await fetch(endpoint, {
        method: "POST",
        body: json ? JSON.stringify(payload) : data,
        ...(json ? { headers: { "Content-Type": "application/json" } } : {}),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          typeof result.error === "string" ? result.error : "Action failed.",
        );
      if (result.url) {
        setInvitation(result.url);
        form.reset();
      } else if (redirectCreated && result.clientId)
        router.push(`/admin/businesses/${result.clientId}`);
      else {
        setMessage(
          result.status ? `Delivery result: ${result.status}.` : "Saved.",
        );
        form.reset();
      }
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Request failed. Check connection before retrying.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      {confirmDialog}
      <fieldset disabled={pending || disabled} className="min-w-0 space-y-3">
        {children}
        <button
          className="ui-button px-4 py-2 text-sm disabled:opacity-50"
          type="submit"
        >
          {pending ? "Working…" : label}
        </button>
      </fieldset>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {invitation && (
        <div className="rounded-lg border border-warning bg-warning-bg p-3 text-sm">
          <p>{linkNote}</p>
          <a href={invitation} className="mt-2 block break-all text-accent">
            {invitation}
          </a>
          <button
            type="button"
            className="ui-button mt-2 px-3 py-1"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(invitation);
                setMessage(`${linkName[0].toUpperCase()}${linkName.slice(1)} copied.`);
              } catch {
                setMessage(`Select and copy the ${linkName}.`);
              }
            }}
          >
            Copy {linkName}
          </button>
          <button
            type="button"
            className="ml-3 underline"
            onClick={() => setInvitation("")}
          >
            Hide link
          </button>
        </div>
      )}
    </form>
  );
}
export function Field({
  name,
  label,
  value = "",
  type = "text",
  required = true,
  min,
  max,
}: {
  name: string;
  label: string;
  value?: string | number;
  type?: string;
  required?: boolean;
  min?: number;
  max?: number;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-muted">{label}</span>
      <input
        className="w-full min-w-0 rounded-lg border border-line bg-input px-3 py-2"
        name={name}
        type={type}
        defaultValue={value}
        required={required}
        min={min}
        max={max}
        minLength={type === "password" ? 16 : undefined}
        maxLength={type === "password" ? 128 : 500}
        autoComplete={type === "password" ? "new-password" : undefined}
      />
    </label>
  );
}
