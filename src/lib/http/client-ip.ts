import { isIP } from "node:net";

/**
 * Best-effort client address for throttling only (never for authorization).
 *
 * Default: the first X-Forwarded-For entry, matching the existing guest-access logic and Render's proxy.
 * That entry can be supplied by the client, so the account bucket never depends on it. When the number of
 * trusted proxies in front of the app is known, set PRONTO_TRUSTED_PROXY_HOPS to take the entry that many
 * places from the right instead (0 ignores the header). Returns null when no usable address is present.
 */
export function clientIpFromHeaders(headers: Headers): string | null {
  const entries = (headers.get("x-forwarded-for") ?? "")
    .split(",").map((value) => value.trim()).filter(Boolean);
  const hops = process.env.PRONTO_TRUSTED_PROXY_HOPS;
  let candidate: string | undefined;
  if (hops !== undefined && hops !== "") {
    const count = Number(hops);
    if (!Number.isInteger(count) || count < 0) return null;
    candidate = count === 0 ? undefined : entries[entries.length - count];
  } else {
    candidate = entries[0];
  }
  const normalized = candidate?.replace(/^\[|\]$/g, "").replace(/^::ffff:/i, "");
  return normalized && isIP(normalized) ? normalized.toLowerCase() : null;
}
