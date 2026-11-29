import { requireUser } from "@/lib/auth";
import { AccountAccess } from "@/components/account-access";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { redirect } from "next/navigation";

export default async function AccessPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const user = await requireUser();
  if (user.role === "operator" && privatePilotEnabled()) redirect("/admin");
  return <AccountAccess user={user} reason={(await searchParams).reason ?? "business-role"}/>;
}
