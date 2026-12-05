import { requireUser } from "@/lib/auth";
import { AccountAccess } from "@/components/account-access";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { redirect } from "next/navigation";

export default async function AccessPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const user = await requireUser();
  const { reason } = await searchParams;
  const pilotOperator = user.role === "operator" && privatePilotEnabled();
  if (pilotOperator && reason !== "business-role") redirect("/admin");
  return <AccountAccess user={user} reason={reason ?? "business-role"} clientApp={pilotOperator} />;
}
