// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isRetryableMetaProviderCode, ProviderSendError } from "@/lib/channels/provider-error";

describe("Meta send error classification", () => {
  it.each([4, 17, 32, 613, 1, 2, 80002, 80006, 130429, 131056])("retries HTTP 400 provider code %s", code => {
    expect(new ProviderSendError("Instagram", 400, code)).toMatchObject({ retryable: true, ambiguous: false });
    expect(new ProviderSendError("Instagram", 403, code)).toMatchObject({ retryable: true, ambiguous: false });
    expect(isRetryableMetaProviderCode(code)).toBe(true);
  });

  it.each([100, 190, 10, 131031, 80015, undefined])("keeps HTTP 400 provider code %s terminal", code => {
    expect(new ProviderSendError("Instagram", 400, code)).toMatchObject({ retryable: false, ambiguous: false });
  });

  it("still retries plain HTTP 429 and keeps 5xx ambiguous rather than retryable", () => {
    expect(new ProviderSendError("WhatsApp", 429)).toMatchObject({ retryable: true, ambiguous: false });
    expect(new ProviderSendError("Instagram", 500, 2)).toMatchObject({ retryable: false, ambiguous: true });
    expect(new ProviderSendError("Instagram", 408)).toMatchObject({ retryable: false, ambiguous: true });
  });

  it("does not retry once the 24-hour messaging window has closed", () => {
    const error = new ProviderSendError("Instagram", 400, 10, 2534022);
    expect(error).toMatchObject({ retryable: false, messagingWindowClosed: true });
    expect(error.message).toMatch(/24-hour messaging window has closed/);
  });

  it("does not classify email provider rejections as Meta rate limits", () => {
    expect(new ProviderSendError("Postmark", 400)).toMatchObject({ retryable: false });
  });
});
