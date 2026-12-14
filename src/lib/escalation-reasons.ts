/** Owner-facing wording for why Pronto handed a conversation over. */
export function handoverReason(code: string | null): string {
  const reasons: Record<string, string> = {
    knowledge_conflict: "Business rules conflict",
    selfserve_handover: "Matches your Do’s and Don’ts",
    human_handoff_requested: "Customer asked for a person",
    unsupported_media: "Message needs a person to review it",
    sender_message_limit: "Customer sent many messages in a short time",
    low_confidence: "Not enough reliable information",
    no_knowledge: "Not covered by business knowledge",
    no_relevant_knowledge: "Not covered by business knowledge",
    transactional_action: "Action requires your team",
    complaint_or_refund: "Complaint or refund enquiry",
    urgent_or_negative_sentiment: "Customer concern needs attention",
  };
  return code && Object.prototype.hasOwnProperty.call(reasons, code) ? reasons[code] : "Your team needs to review this enquiry";
}

/**
 * The owner's Do's and Don'ts line that triggered a handover, if that's why it
 * happened. Triage records it as: Do's and Don'ts line N (LINE): model reason.
 * Only the owner's own line is returned, never the model's reasoning.
 */
export function matchedDosAndDontsLine(code: string | null, detail: string | null): string | null {
  if (code !== "selfserve_handover" || !detail) return null;
  const match = /^Do's and Don'ts line \d+ \(([\s\S]{1,160}?)\): /.exec(detail);
  const line = match?.[1].replace(/^[-*•]\s*/, "").replace(/\s+/g, " ").trim();
  return line || null;
}

/** Why Pronto handed over, with the matched Do's and Don'ts line when there is one. */
export function handoverWhy(code: string | null, detail: string | null): string {
  const line = matchedDosAndDontsLine(code, detail);
  return line ? `Matches your Do’s and Don’ts: “${line}”` : handoverReason(code);
}
