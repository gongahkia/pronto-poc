import { z } from "zod";
import { privatePilotEnabled } from "@/lib/pilot-policy";

export function pilotPrivacyPublication() {
  if (!privatePilotEnabled()) return null;
  const contact = z.email().safeParse(process.env.PRONTO_PRIVACY_CONTACT_EMAIL?.trim());
  const operator = process.env.PRONTO_PRIVACY_OPERATOR_NAME?.trim();
  return contact.success && operator ? { email: contact.data, operator } : null;
}
