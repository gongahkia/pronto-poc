import { recordErrorEvent } from "@/lib/error-tracking";

// Failed Instagram webhooks, shown in the admin's service log and error count.
// The event name says what went wrong. Only the kind of error is saved: never
// the payload, a customer's id or the error's own text.

export type WebhookFailure = "signature_rejected" | "invalid_payload" | "account_routing" | "database" | "processing";

const REPEAT_MS = 10 * 60_000;
const lastSeen = new Map<WebhookFailure, number>();

export function classifyWebhookFailure(error: unknown): WebhookFailure {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (/^[0-9A-Z]{5}$/.test(code) || /^E[A-Z]+$/.test(code)) return "database";
  const message = error instanceof Error ? error.message : "";
  if (/^Invalid Instagram (batch|account)\.$/.test(message)) return "invalid_payload";
  if (/routing is ambiguous|account mismatch/.test(message)) return "account_routing";
  return "processing";
}

/** Meta retries for hours and anyone can post a bad signature, so each kind is saved at most every 10 minutes. */
export async function recordWebhookFailure(kind: WebhookFailure, error?: unknown, now = Date.now()): Promise<boolean> {
  if (now - (lastSeen.get(kind) ?? -Infinity) < REPEAT_MS) return false;
  lastSeen.set(kind, now);
  const code = error && typeof error === "object" && "code" in error ? String(error.code).slice(0, 20) : null;
  await recordErrorEvent({
    eventName: `instagram.webhook_${kind}`, source: "webhook",
    severity: kind === "signature_rejected" || kind === "invalid_payload" ? "warning" : "error",
    message: `Instagram webhook failed (${kind}).`,
    metadata: { errorName: error instanceof Error ? error.name : null, errorCode: code },
  });
  return true;
}

export function resetWebhookFailures() { lastSeen.clear(); }
