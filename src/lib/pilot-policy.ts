import { guestAccessEnabled } from "@/lib/guest-policy";

export function privatePilotEnabled(): boolean {
  return process.env.PRONTO_PRIVATE_PILOT_ENABLED === "1" && !guestAccessEnabled();
}

export function requirePrivatePilot(): void {
  if (!privatePilotEnabled()) throw new Error("Private pilot is unavailable on this deployment.");
}
