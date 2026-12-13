import { pilotSettings } from "@/lib/private-pilot";
import { pilotConnectionNotice } from "@/lib/channels/instagram-pilot";
import { customerSimulatorEnabled } from "@/lib/customer-simulator-policy";
import { DemoQueuePump } from "@/components/demo-queue-pump";
import { demoBusinessScope } from "@/lib/demo-business";
import { requestDrivenDemoProcessing } from "@/lib/deployment-profile";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { hasStaffCapability, canViewBusinessConversation } from "@/lib/staff-permissions";
import { selfServeUIEnabled } from "@/lib/self-serve/settings";
import { snapshot } from "@/lib/self-serve/store";
import { SelfServeWorkspace } from "@/components/self-serve/workspace";
import { ProntoAiWidget } from "@/components/pronto-ai/pronto-ai-widget";
export async function SelfServeFrame({
  children,
  allowReadOnly = false,
}: {
  children: React.ReactNode;
  allowReadOnly?: boolean;
}) {
  if (!selfServeUIEnabled()) notFound();
  const user = await requireUser("client");
  if (!user.clientId) notFound();
  const canManageKnowledge = await hasStaffCapability(
    user,
    user.clientId,
    "knowledge.approve",
  );
  if (!canManageKnowledge && !allowReadOnly)
    return (
      <main className="p-8">
        <h1>Workspace access required</h1>
        <p>
          Ask your business owner for permission to manage business knowledge.
        </p>
      </main>
    );
  const business = (
    await query<{ name: string; status: string }>("select name, status from clients where id=$1", [
      user.clientId,
    ])
  ).rows[0];
  const pilot = await pilotSettings(user.clientId);
  let showSetupLink = false;
  if (pilot?.paused && business?.status === "draft" && canManageKnowledge &&
      await hasStaffCapability(user, user.clientId, "channel.activate")) {
    const { rows: [setup] } = await query<{ started: boolean }>(
      "select exists (select 1 from audit_logs where client_id=$1 and action='pilot.resumed') as started",
      [user.clientId],
    );
    showSetupLink = setup?.started === false;
  }
  return (
    <>
      {user.clientId === demoBusinessScope().clientId &&
        requestDrivenDemoProcessing() && <DemoQueuePump />}
      <SelfServeWorkspace
        name={business?.name ?? "Your business"}
        canManageKnowledge={canManageKnowledge}
        canViewConversations={await canViewBusinessConversation(user, user.clientId)}
        simulatorEnabled={customerSimulatorEnabled()}
        privatePilot={Boolean(pilot)}
        showSetupLink={showSetupLink}
        connectionNotice={pilot ? await pilotConnectionNotice(user.clientId) : null}
        initial={
          canManageKnowledge
            ? JSON.parse(JSON.stringify(await snapshot(user.clientId)))
            : {
                settings: null,
                sources: [],
                rules: [],
                conflicts: [],
                jobs: [],
              }
        }
      >
        {children}
        <ProntoAiWidget />
      </SelfServeWorkspace>
    </>
  );
}
