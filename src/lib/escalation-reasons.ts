/** Owner-facing wording for why Pronto handed a conversation over. */
export function handoverReason(code: string | null): string {
  const reasons: Record<string, string> = {
    knowledge_conflict: "Business rules conflict",
    selfserve_handover: "Matches one of your business rules",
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
 * The owner's business rule that triggered a handover, if that's why it
 * happened. Triage records it as: Business rule N (RULE): model reason.
 * Handovers recorded before rules and Do's and Don'ts merged read
 * "Do's and Don'ts line N (LINE): ..." and are matched too.
 * Only the owner's own rule is returned, never the model's reasoning.
 */
export function matchedRule(code: string | null, detail: string | null): string | null {
  if (code !== "selfserve_handover" || !detail) return null;
  const match = /^(?:Business rule|Do's and Don'ts line) \d+ \(([\s\S]{1,160}?)\): /.exec(detail);
  const rule = match?.[1].replace(/^[-*•]\s*/, "").replace(/\s+/g, " ").trim();
  return rule || null;
}

/** Why Pronto handed over, with the matched business rule when there is one. */
export function handoverWhy(code: string | null, detail: string | null): string {
  const rule = matchedRule(code, detail);
  return rule ? `Matches your business rule: “${rule}”` : handoverReason(code);
}
