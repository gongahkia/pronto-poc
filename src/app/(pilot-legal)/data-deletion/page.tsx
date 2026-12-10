import type { Metadata } from "next";
import { metaDataDeletionStatus } from "@/lib/channels/meta-deauthorization";

export const metadata: Metadata = { title: "Pronto Pilot Data Deletion" };

const statusText: Record<string, string> = {
  received: "Received. The Instagram connection was removed and its access token erased. Remaining records are being reviewed.",
  in_progress: "In progress. We are deleting the remaining records covered by this request.",
  completed: "Completed.",
  no_data: "Completed. Pronto held no Instagram connection for this Meta account.",
};

export default async function PilotDataDeletionPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const { code } = await searchParams;
  const request = typeof code === "string" ? await metaDataDeletionStatus(code) : null;
  return (
    <>
      <h1>Request deletion of your data</h1>
      {typeof code === "string" && (
        <section>
          <h2>Deletion request status</h2>
          {request ? (
            <p>
              Confirmation code <strong>{code}</strong>, received{" "}
              {request.created_at.toLocaleDateString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium" })}:{" "}
              {statusText[request.status] ?? "Received."}
            </p>
          ) : (
            <p>We could not find a deletion request with that confirmation code. Contact us using the details below.</p>
          )}
        </section>
      )}
      <p>Use these instructions to request deletion of information Pronto holds for the private Instagram messaging pilot.</p>
      <section>
        <h2>Send a request</h2>
        <p>
          Email the privacy contact below with the subject <strong>Pronto data deletion request</strong>. Include the Instagram handle you used, the handle of the business you messaged, and the approximate date. If you manage a business workspace, include your workspace name and sign-in email. Leave passwords, access tokens and message content out of your email.
        </p>
      </section>
      <section>
        <h2>What happens next</h2>
        <p>
          We’ll acknowledge your request, verify your identity or authority and confirm which information it covers. We may coordinate with the business that received your messages. We’ll confirm the outcome and explain any records we need to retain or limits on removal from backups.
        </p>
        <p>
          To remove copies held by Instagram or by the business outside Pronto, contact Meta or the business directly.
        </p>
      </section>
    </>
  );
}
