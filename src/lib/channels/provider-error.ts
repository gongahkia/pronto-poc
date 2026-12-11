// Meta Graph reports throttling as HTTP 400/403 with an error code rather than
// HTTP 429: 4 (application), 17 (user), 32 (page), 613 (calls within the
// window), Business Use Case limits 80001-80014, and WhatsApp throughput/pair
// limits 130429/131056. Codes 1 (unknown) and 2 (service temporarily
// unavailable) are transient. A 4xx response means Meta rejected the request,
// so these are safe to retry; 5xx responses stay ambiguous.
const META_RETRYABLE_CODES = new Set([1, 2, 4, 17, 32, 613, 130429, 131056]);
const META_BUSINESS_USE_CASE_RATE_LIMIT = { min: 80001, max: 80014 };
// Instagram/Messenger: the 24-hour standard messaging window has closed.
const META_MESSAGING_WINDOW_SUBCODES = new Set([2534022, 2018278]);

export function isRetryableMetaProviderCode(code: number | undefined): boolean {
  if (code === undefined) return false;
  return META_RETRYABLE_CODES.has(code) ||
    (code >= META_BUSINESS_USE_CASE_RATE_LIMIT.min && code <= META_BUSINESS_USE_CASE_RATE_LIMIT.max);
}

export class ProviderSendError extends Error {
  readonly retryable: boolean;
  readonly ambiguous: boolean;
  readonly statusCode: number;
  readonly providerCode?: number;
  readonly providerSubcode?: number;
  readonly messagingWindowClosed: boolean;

  constructor(provider: string, statusCode: number, providerCode?: number, providerSubcode?: number) {
    const windowClosed = providerSubcode !== undefined && META_MESSAGING_WINDOW_SUBCODES.has(providerSubcode);
    super(provider === "WhatsApp" && providerCode === 131031
      ? "WhatsApp business account restricted (Meta code 131031); review WhatsApp Manager."
      : windowClosed
        ? `${provider} 24-hour messaging window has closed (provider code ${providerCode ?? "unknown"}).`
        : `${provider} send returned HTTP ${statusCode}${providerCode ? ` (provider code ${providerCode})` : ""}.`);
    this.name = "ProviderSendError";
    this.statusCode = statusCode;
    this.providerCode = providerCode;
    this.providerSubcode = providerSubcode;
    this.messagingWindowClosed = windowClosed;
    this.ambiguous = statusCode === 408 || statusCode >= 500;
    this.retryable = !windowClosed && (statusCode === 429 ||
      (!this.ambiguous && statusCode >= 400 && isRetryableMetaProviderCode(providerCode)));
  }
}

export class AmbiguousProviderAcceptanceError extends Error {
  constructor(provider: string) {
    super(`${provider} acceptance could not be confirmed; manual reconciliation required.`);
    this.name = "AmbiguousProviderAcceptanceError";
  }
}

export class ChannelPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelPolicyError";
  }
}
