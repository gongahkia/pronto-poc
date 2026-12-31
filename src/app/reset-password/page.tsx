import { notFound } from "next/navigation";
import { PasswordReset } from "@/components/password-reset";
import { privatePilotEnabled } from "@/lib/pilot-policy";
export const dynamic = "force-dynamic";
export default function Page() {
  if (!privatePilotEnabled()) notFound();
  return <PasswordReset />;
}
