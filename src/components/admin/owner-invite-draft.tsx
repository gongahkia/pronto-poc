"use client";

import { useState } from "react";
import { Mail } from "lucide-react";

export function OwnerInviteDraft({
  businessName,
  ownerName,
  ownerEmail,
  invitationUrl,
}: {
  businessName: string;
  ownerName: string;
  ownerEmail: string;
  invitationUrl: string;
}) {
  const [subject, setSubject] = useState(`Your Pronto invite for ${businessName}`);
  const [message, setMessage] = useState(
    `Hi ${ownerName},\n\nThanks for trying Pronto with us. We’ve set up a workspace for ${businessName}. We’d love to hear what you think, and we’re happy to walk you through connecting Instagram and preparing your first replies.`,
  );
  const body = [
    message.trim(),
    `Join your workspace: ${invitationUrl}\nThis private invite expires in 48 hours.`,
    "See you inside,\nKeith and Gabriel\nAdPronto",
  ].filter(Boolean).join("\n\n");
  const recipient = encodeURIComponent(ownerEmail).replace(/%40/g, "@");
  const draftSubject = subject.replace(/[\r\n]/g, " ");
  const mailto = `mailto:${recipient}?subject=${encodeURIComponent(draftSubject)}&body=${encodeURIComponent(body.replace(/\r?\n/g, "\r\n"))}`;

  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <p className="break-all text-sm text-muted">To {ownerEmail}</p>
      <a href={mailto} className="ui-button inline-flex items-center gap-2 px-4 py-2 text-sm">
        <Mail size={16} aria-hidden="true" /> Open email draft
      </a>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Customize email</summary>
        <label className="mt-3 block">
          Subject
          <input className="mt-1 block w-full rounded-lg border border-line bg-input p-2" value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} />
        </label>
        <label className="mt-3 block">
          Message
          <textarea className="mt-1 block w-full rounded-lg border border-line bg-input p-2" value={message} rows={6} maxLength={1200} onChange={(event) => setMessage(event.target.value)} />
        </label>
        <p className="mt-2 text-muted">The draft includes the private link and a sign-off from Keith and Gabriel at AdPronto.</p>
      </details>
    </div>
  );
}
