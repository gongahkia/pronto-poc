import type { Metadata } from "next";
import { retentionDays } from "@/lib/privacy-erase";

export const metadata: Metadata = { title: "Pronto Pilot Data Deletion" };

// Founders set the committed timeframe (free text such as "30 days") once agreed;
// until then the page promises only to state it at acknowledgement.
function deletionTimeframe(): string | null {
  const value = process.env.PRONTO_PRIVACY_DELETION_TIMEFRAME?.trim();
  return value && value.length <= 60 ? value : null;
}

export default function PilotDataDeletionPage() {
  const timeframe = deletionTimeframe();
  const retention = retentionDays();
  return (
    <>
      <h1>Request deletion of your data</h1>
      <p>Use these instructions to request deletion of information Pronto holds for the private Instagram messaging pilot.</p>
      <section>
        <h2>Send a request</h2>
        <p>
          You can ask the business you messaged, which will pass your request to Pronto, or email the privacy contact below with the subject <strong>Pronto data deletion request</strong>. Include the Instagram handle you used, the handle of the business you messaged, and the approximate date. If you manage a business workspace, include your workspace name and sign-in email. Leave passwords, access tokens and message content out of your email.
        </p>
      </section>
      <section>
        <h2>What happens next</h2>
        <p>
          We’ll acknowledge your request, verify your identity or authority and confirm which information it covers. We may coordinate with the business that received your messages.
        </p>
        <p>
          A Pronto operator then permanently deletes, for that business, your conversations and messages, the profile details cached from Instagram (such as your name and username), and the related reply, handover, notification, feedback and analysis records. Usage counts the business has already been billed for are kept without any link to you. We keep only a minimal record that a deletion took place: when, for which business, and how many records were removed. It does not contain your messages, name or handle.
        </p>
        <p>
          {timeframe
            ? `We aim to complete deletion within ${timeframe} of verifying your request.`
            : "We’ll tell you the expected timeframe when we acknowledge your request."}{" "}
          We’ll confirm the outcome and explain any records we need to retain or limits on removal from backups.
        </p>
        {retention ? (
          <p>
            Separately from requests, Pronto automatically deletes pilot conversations {retention} days after their last message.
          </p>
        ) : null}
        <p>
          To remove copies held by Instagram or by the business outside Pronto, contact Meta or the business directly.
        </p>
      </section>
    </>
  );
}
