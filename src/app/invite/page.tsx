import { notFound } from "next/navigation";
import { WorkspaceInvitation } from "@/components/workspace-invitation";
import { privatePilotEnabled } from "@/lib/pilot-policy";
export const dynamic = "force-dynamic";
export default function Page() {
  if (!privatePilotEnabled()) notFound();
  return <WorkspaceInvitation />;
}
