import type { Channel } from "@/lib/types";
import { query } from "@/lib/db";
import { metaGraphVersion } from "@/lib/env";
import { decryptChannelCredentials } from "./credentials";
import { requestInstagramGraph } from "./instagram-graph";

export function createStagingInstagramTest(channel: Channel, username: string) {
  if (process.env.PRONTO_ENVIRONMENT !== "staging" || channel.kind !== "instagram" ||
      channel.status !== "draft" || channel.settings.privatePilot !== true ||
      channel.settings.authMode !== "unified_login") {
    throw new Error("A connected private staging Instagram draft is required.");
  }
  const tester = username.trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_.]{1,30}$/.test(tester)) throw new Error("Enter the Instagram tester username.");
  return { username: tester };
}

type StagingTest = ReturnType<typeof createStagingInstagramTest> & { senderId?: string };

function stagingTestConfig(channel: Channel): StagingTest | undefined {
  if (process.env.PRONTO_ENVIRONMENT !== "staging" || channel.kind !== "instagram" ||
      channel.status !== "active" || channel.settings.privatePilot !== true ||
      channel.settings.authMode !== "unified_login" || channel.settings.connectionState !== "connected") return;
  const test = channel.settings.stagingTest as Partial<StagingTest> | undefined;
  if (test && typeof test.username === "string") return test as StagingTest;
}

export function stagingInstagramTesterAllows(channel: Channel, senderId: string): boolean {
  return !("stagingTest" in channel.settings) || stagingTestConfig(channel)?.senderId === senderId;
}

export async function verifyStagingInstagramTester(channel: Channel, senderId: string): Promise<boolean> {
  if (!("stagingTest" in channel.settings)) return true;
  const test = stagingTestConfig(channel);
  if (!test) return false;
  if (test.senderId) return test.senderId === senderId;
  if (!/^\d+$/.test(senderId)) return false;

  const token = decryptChannelCredentials(channel).credentials.accessToken;
  if (typeof token !== "string") return false;
  const result = await requestInstagramGraph({ version: metaGraphVersion(), path: senderId,
    token, query: { fields: "id,username" } });
  if (!result.ok || result.body.id !== senderId || typeof result.body.username !== "string" ||
      result.body.username.toLowerCase() !== test.username) return false;

  // Pin the verified app-scoped identity only while this exact test and connection are current.
  const updated = await query(`update channels set settings=jsonb_set(settings, '{stagingTest,senderId}', to_jsonb($3::text))
    where id=$1 and client_id=$2 and status='active' and settings->>'connectionState'='connected'
      and settings->'stagingTest'->>'username'=$4 and coalesce(settings->'stagingTest'->>'senderId',$3)=$3
      and encrypted_credentials=$5 and credentials_encryption_nonce=$6 and credentials_encryption_tag=$7
    returning id`, [channel.id, channel.client_id, senderId, test.username,
      channel.encrypted_credentials, channel.credentials_encryption_nonce, channel.credentials_encryption_tag]);
  return updated.rowCount === 1;
}
