import { logWarn } from "@/lib/logger";
import { InstagramConnectionError } from "./instagram-connection-result";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { appBaseUrl, metaGraphVersion } from "@/lib/env";
import { privatePilotEnabled } from "@/lib/pilot-policy";

const metaEnvironment = z.object({
  PRONTO_PILOT_META_ENABLED: z.literal("1"),
  META_APP_ID: z.string().regex(/^\d+$/),
  META_APP_SECRET: z.string().min(16),
  META_INSTAGRAM_CONFIG_ID: z.string().regex(/^\d+$/),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(32),
});

export function inspectPilotMetaConfig() {
  if (!privatePilotEnabled()) return { config: null, invalidSettings: ["private pilot deployment flags"] };
  const parsed = metaEnvironment.safeParse(process.env);
  if (!parsed.success) {
    return { config: null, invalidSettings: parsed.error.issues.map(({ path }) => String(path[0])) };
  }
  const base = URL.parse(appBaseUrl());
  if (!base || base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
      (process.env.NODE_ENV === "production" && base.protocol !== "https:")) {
    return { config: null, invalidSettings: ["APP_BASE_URL"] };
  }
  return { invalidSettings: [], config: {
    appId: parsed.data.META_APP_ID,
    appSecret: parsed.data.META_APP_SECRET,
    configId: parsed.data.META_INSTAGRAM_CONFIG_ID,
    verifyToken: parsed.data.META_WEBHOOK_VERIFY_TOKEN,
    redirectUri: `${base.origin}/api/client/instagram-unified/callback`,
  } };
}

export function pilotMetaConfig() {
  return inspectPilotMetaConfig().config;
}
export type PilotMetaConfig = NonNullable<ReturnType<typeof pilotMetaConfig>>;
export const nonceHash = (nonce: string) => createHash("sha256").update(nonce).digest("hex");
export function equalSecret(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export function unifiedAuthorizationUrl(config: PilotMetaConfig, state: string) {
  const url = new URL("https://www.facebook.com/dialog/oauth");
  for (const [key, value] of Object.entries({ client_id: config.appId, config_id: config.configId,
    redirect_uri: config.redirectUri, response_type: "code", prompt: "login", state })) url.searchParams.set(key, value);
  return url.toString();
}

// Provider bodies/URLs may contain tokens. Only controlled errors cross this boundary.
export async function unifiedGraph(path: string, token: string, options: {
  query?: Record<string, string>; method?: "GET" | "POST" | "DELETE"; form?: Record<string, string>; fetchFn?: typeof fetch; timeoutMs?: number;
} = {}): Promise<Record<string, unknown>> {
  if (!/^(oauth\/access_token|debug_token|me(?:\/assigned_instagram_accounts)?|\d+(?:\/subscribed_apps)?)$/.test(path)) throw new Error("Unsupported Meta path.");
  const url = new URL(`https://graph.facebook.com/${metaGraphVersion()}/${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
  try {
    const response = await (options.fetchFn ?? fetch)(url, { method: options.method ?? "GET", redirect: "error", cache: "no-store",
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
      ...(options.form ? { body: new URLSearchParams(options.form) } : {}) });
    if (!response.ok) throw new Error("Meta rejected the connection request.");
    const text = await response.text(); if (text.length > 131072) throw new Error("Meta response exceeded the connection limit.");
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value) || "error" in value) throw new Error("Meta returned an invalid connection response.");
    return value as Record<string, unknown>;
  } catch { throw new Error("Meta connection check failed. Reconnect or contact Pronto."); }
}

export async function exchangeUnifiedCode(code: string, config: PilotMetaConfig, fetchFn = fetch) {
  const response = await unifiedGraph("oauth/access_token", `${config.appId}|${config.appSecret}`, {
    query: { client_id: config.appId, client_secret: config.appSecret, redirect_uri: config.redirectUri, code }, fetchFn });
  if (typeof response.access_token !== "string" || !response.access_token) throw new Error("Meta did not return a connection token.");
  const token = response.access_token;
  const debug = await unifiedGraph("debug_token", `${config.appId}|${config.appSecret}`, { query: { input_token: token }, fetchFn });
  const data = z.object({ is_valid: z.literal(true), app_id: z.literal(config.appId), user_id: z.string().regex(/^\d+$/),
    scopes: z.array(z.string()), expires_at: z.number().nonnegative(), data_access_expires_at: z.number().nonnegative().optional() }).parse(debug.data);
  if (!["instagram_basic", "instagram_manage_messages"].every(p => data.scopes.includes(p))) throw new InstagramConnectionError("permission_missing", "Instagram messaging permission was not granted.");
  if ([data.expires_at, data.data_access_expires_at].some(exp => exp && exp * 1000 <= Date.now())) throw new Error("Meta connection token is expired.");
  const business = await unifiedGraph("me", token, { query: { fields: "id,client_business_id" }, fetchFn });
  const businessId = z.string().regex(/^\d+$/).parse(business.client_business_id);
  // Ids a Meta deauthorise/data-deletion signed_request may carry for this
  // connection: debug_token user_id and the token's /me id (the app-scoped user
  // id for user tokens, the system user for business-integration tokens).
  const tokenUserId = z.string().regex(/^\d+$/).optional().catch(undefined).parse(business.id);
  const metaUserIds = [...new Set([data.user_id, ...(tokenUserId ? [tokenUserId] : [])])];
  const accounts = await unifiedGraph("me/assigned_instagram_accounts", token, { query: { fields: "id,username", limit: "2" }, fetchFn });
  const list = z.array(z.object({ id: z.string().regex(/^\d+$/), username: z.string().min(1).max(100) })).parse(accounts.data);
  if (!list.length) throw new InstagramConnectionError("no_professional_account");
  if (list.length > 1 || accounts.paging && typeof accounts.paging === "object" && "next" in accounts.paging) throw new InstagramConnectionError("several_accounts", "Select exactly one Instagram account for this workspace.");
  return { token, businessId, account: list[0], systemUserId: data.user_id, metaUserIds, expiresAt: data.expires_at ? new Date(data.expires_at * 1000).toISOString() : null,
    dataAccessExpiresAt: data.data_access_expires_at ? new Date(data.data_access_expires_at * 1000).toISOString() : null };
}

export async function ensureUnifiedSubscription(accountId: string, token: string, appId: string, fetchFn = fetch) {
  const inspect = async () => {
    const response = await unifiedGraph(`${accountId}/subscribed_apps`, token, { query: { fields: "id,subscribed_fields", limit: "100" }, fetchFn });
    const rows = z.array(z.object({ id: z.string().optional(), subscribed_fields: z.array(z.string().regex(/^[a-z_]+$/)) })).parse(response.data);
    const paging = response.paging as { next?: unknown } | undefined;
    const own = rows.filter(row => row.id === appId || !row.id && rows.length === 1 && !paging?.next);
    if (own.length > 1 || !own.length && paging?.next) throw new Error("Meta subscription list is ambiguous.");
    return own[0]?.subscribed_fields ?? [];
  };
  const fields = await inspect();
  if (!fields.includes("messages")) {
    const response = await unifiedGraph(`${accountId}/subscribed_apps`, token, { method: "POST", form: { subscribed_fields: [...new Set([...fields, "messages"])].join(",") }, fetchFn });
    if (response.success !== true) throw new Error("Meta subscription acceptance is uncertain. Check before retrying.");
    if (!(await inspect()).includes("messages")) throw new Error("Meta subscription could not be confirmed.");
  }
  // Edited messages have their own field. It is a bonus: the app may not offer
  // it, and connecting must still work without it.
  try {
    const current = await inspect();
    if (!current.includes("message_edit")) await unifiedGraph(`${accountId}/subscribed_apps`, token,
      { method: "POST", form: { subscribed_fields: [...new Set([...current, "messages", "message_edit"])].join(",") }, fetchFn });
  } catch { logWarn("instagram.message_edit_not_subscribed", {}); }
}
