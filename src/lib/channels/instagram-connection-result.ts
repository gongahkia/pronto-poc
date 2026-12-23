/** Why connecting Instagram, or switching it on afterwards, didn't work. */
export const INSTAGRAM_CONNECTION_MESSAGES = {
  cancelled: "Instagram wasn't connected because the Meta sign-in was closed or declined. Press Connect Instagram to try again.",
  link_expired: "That sign-in took too long or was already used. Press Connect Instagram to start again.",
  permission_missing: "Pronto needs permission to read and send Instagram messages. Connect again and leave every permission switched on.",
  no_professional_account: "Meta didn't share a professional Instagram account. In the Instagram app, switch to a business or creator account, then connect again and select it.",
  several_accounts: "You selected more than one Instagram account. Connect again and select only the account Pronto should answer.",
  different_account: "This isn't the Instagram account this workspace was set up with. Connect again with the original account, or ask Pronto to change it.",
  account_in_use: "This Instagram account is already connected to another Pronto workspace. Ask Pronto for help.",
  message_delivery: "Your account is connected, but Meta hasn't confirmed that it will send Pronto your messages. Press Check message subscription in a few minutes.",
  rules_not_ready: "Your account is connected, but your business rules aren't ready. Resolve any conflicting rules, then press Start customer replies.",
  not_ready: "Your account is connected, but Pronto couldn't switch it on. We've been told and will look into it.",
  meta_unavailable: "Pronto couldn't finish connecting with Meta. Please try again in a few minutes.",
} as const;
export type InstagramConnectionReason = keyof typeof INSTAGRAM_CONNECTION_MESSAGES;

export class InstagramConnectionError extends Error {
  constructor(public readonly reason: InstagramConnectionReason, detail: string = INSTAGRAM_CONNECTION_MESSAGES[reason]) {
    super(detail); this.name = "InstagramConnectionError";
  }
}

export function instagramConnectionReason(error: unknown, fallback: InstagramConnectionReason = "meta_unavailable"): InstagramConnectionReason {
  if (error instanceof InstagramConnectionError) return error.reason;
  // channels_private_instagram_account_idx: one live workspace per Instagram account.
  if (error && typeof error === "object" && (error as { constraint?: unknown }).constraint === "channels_private_instagram_account_idx") return "account_in_use";
  return fallback;
}
