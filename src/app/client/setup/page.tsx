import "@/components/self-serve/self-serve.css";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { pilotSettings } from "@/lib/private-pilot";
import { pilotMetaConfig } from "@/lib/channels/instagram-unified";
import { getSettings } from "@/lib/self-serve/store";
import { listOnboardingStages } from "@/lib/onboarding";
import { getChannelActivationSummary } from "@/lib/managed-approvals";
import { hasStaffCapability } from "@/lib/staff-permissions";
import { SelfServeFrame } from "@/components/self-serve/frame";
import { Header } from "@/components/self-serve/workspace";
import { PilotSetup } from "@/components/pilot-setup";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ connection?: string; welcome?: string }> }) {
  if (!privatePilotEnabled()) notFound();
  const actor = await requireUser("client");
  if (!actor.clientId || !await hasStaffCapability(actor, actor.clientId, "channel.activate")) notFound();
  const pilot = await pilotSettings(actor.clientId); if (!pilot) notFound();
  const rows = (await query<{ id: string; name: string; status: string; settings: Record<string, unknown>; updated_at: Date }>(
    "select id,name,status,settings,updated_at from channels where client_id=$1 and kind='instagram' and settings->>'privatePilot'='true' order by created_at", [actor.clientId])).rows;
  const channels = await Promise.all(rows.map(async row => ({ id: row.id, name: row.name, status: row.status,
    username: String(row.settings.connectedUsername ?? ""), state: String(row.settings.connectionState ?? "not_connected"),
    revision: row.updated_at.toISOString(), approved: (await getChannelActivationSummary(actor.clientId!, row.id)).approval })));
  const stages = (await listOnboardingStages(actor.clientId)).map(({ stage, state, revision, details, evidence }) => ({ stage, state, revision, details, evidence }));
  const params = await searchParams;
  return <SelfServeFrame><Header title="Set up Pronto" description="Connect Instagram, review your business setup and choose when replies start." />
    <PilotSetup paused={pilot.paused} prepared={Boolean((await getSettings(actor.clientId))?.enabled)} metaConfigured={Boolean(pilotMetaConfig())}
      channels={channels} stages={stages} connectionResult={params.connection} showWelcome={params.welcome === "1"} /></SelfServeFrame>;
}
