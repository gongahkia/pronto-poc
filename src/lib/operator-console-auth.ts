import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { privatePilotEnabled } from "@/lib/pilot-policy";
export async function requireConsoleOperator() {
  const actor = await requireUser("operator");
  if (!privatePilotEnabled()) notFound();
  return actor;
}
