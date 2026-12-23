import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/http/csrf";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { setPilotPaused } from "@/lib/private-pilot";
import { INSTAGRAM_CONNECTION_MESSAGES } from "@/lib/channels/instagram-connection-result";
import { disconnectPilotInstagram, recheckPilotSubscription, startCustomerReplies } from "@/lib/channels/instagram-pilot";
import { initializeSelfServe } from "@/lib/self-serve/store";
import { approveConfiguration } from "@/lib/managed-approvals";
import { changeOnboardingStage, isOnboardingStage } from "@/lib/onboarding";
import { requireStaffCapability } from "@/lib/staff-permissions";
export async function POST(request: Request) {
  const csrf = assertSameOrigin(request); if (csrf) return csrf;
  const actor = await requireUser("client");
  if (!privatePilotEnabled() || !actor.clientId) return NextResponse.json({ error: "Unavailable." }, { status: 404 });
  try {
    const input = await request.json();
    if (input.action === "pause") await setPilotPaused(actor, actor.clientId, true);
    else if (input.action === "resume") await startCustomerReplies(actor, actor.clientId);
    else if (input.action === "disconnect") await disconnectPilotInstagram(actor, z.uuid().parse(input.channelId));
    else if (input.action === "check_subscription") {
      const reason = await recheckPilotSubscription(actor, z.uuid().parse(input.channelId));
      return NextResponse.json({ ok: true, activated: !reason, ...(reason && { reason, message: INSTAGRAM_CONNECTION_MESSAGES[reason] }) });
    }
    else if (input.action === "prepare") {
      await requireStaffCapability(actor, actor.clientId, "knowledge.approve");
      await initializeSelfServe(actor.clientId, actor.userId);
    } else if (input.action === "approve_channel") await approveConfiguration({ actor, clientId: actor.clientId,
      kind: "channel", targetId: z.uuid().parse(input.channelId), revision: z.string().max(100).parse(input.revision), evidence: z.string().trim().min(1).max(2000).parse(input.evidence) });
    else if (input.action === "approve_stage" && isOnboardingStage(input.stage)) await changeOnboardingStage({ actor, clientId: actor.clientId,
      stage: input.stage, action: "approve", expectedRevision: z.number().int().min(1).parse(input.revision) });
    else return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (error) { return NextResponse.json({ error: error instanceof Error && error.name !== "ZodError" ? error.message : "Check the supplied workspace details." }, { status: 409 }); }
}
