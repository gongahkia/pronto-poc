// The Pronto user guide: first draft, written from the app's features. Pronto
// AI retrieves from these sections to answer owners' questions, so edit the
// wording here (Keith owns the final copy). Keep each section about one task,
// and point `href` at the portal page where the owner does it.

export type GuideSection = {
  id: string;
  title: string;
  href: string;
  linkLabel: string;
  keywords: string[];
  body: string;
};

export const userGuide: GuideSection[] = [
  {
    id: "what-is-pronto",
    title: "What Pronto does",
    href: "/client/home",
    linkLabel: "Open Home",
    keywords: ["pronto", "how it works", "start", "overview", "ai", "assistant", "instagram"],
    body: `Pronto answers your customers' Instagram messages for you, using only what your business rules say and in your brand voice. When a question isn't covered by your rules, when two rules disagree, or when a rule says to hand over, Pronto stops and quietly hands the conversation to you. The customer isn't told; you reply in Instagram as usual. Home shows what Pronto knows, how it sounds, and anything that needs your attention.`,
  },
  {
    id: "add-business-rules",
    title: "Add business rules",
    href: "/client/rules",
    linkLabel: "Open Business rules",
    keywords: ["rule", "rules", "source", "add", "upload", "menu", "hours", "policy", "faq", "knowledge", "information", "teach"],
    body: `Business rules are what Pronto knows about your business. Go to Business rules and choose Add source. You can type or paste text (up to 10,000 characters), add a public web page by its link, or upload a file: PDF, Word, TXT, Markdown, CSV, Excel (XLSX) or a photo of a menu or sign (JPG, PNG, WebP, HEIC), up to 25 MB. Pronto reads the source and turns it into short rules, each checked against your original wording. New rules go live once checked. A source shows "Processing" while Pronto works; you can leave the page.`,
  },
  {
    id: "upload-problems",
    title: "When a source fails or stays processing",
    href: "/client/rules",
    linkLabel: "Open Business rules",
    keywords: ["failed", "error", "stuck", "processing", "not working", "csv", "excel", "xlsx", "upload", "retry", "allowance", "limit"],
    body: `If a source fails, its card says why and offers Retry. Common reasons: the file has no readable text (try a text, CSV or XLSX version instead of a scan), the page blocks automated reading (paste the text instead), or the workspace has used today's AI allowance for setup work. In that last case Pronto keeps the rest of the allowance for customer replies and continues processing automatically after the daily reset (midnight UTC, 8am in Singapore). If it keeps happening, ask your Pronto contact to raise the workspace allowance.`,
  },
  {
    id: "edit-or-remove-rules",
    title: "Edit, remove or fix a rule",
    href: "/client/rules",
    linkLabel: "Open Business rules",
    keywords: ["edit", "change", "wrong", "remove", "delete", "outdated", "fix", "update", "correct"],
    body: `In Business rules, open a source to see its rules. Use the pencil to edit a rule's wording; Pronto re-checks it before it goes live again. Use the bin to remove a rule, or Remove source to take down everything that came from one source. If Pronto said something wrong to a customer, the quickest fix is usually to add or correct the rule that covers it.`,
  },
  {
    id: "conflicts",
    title: "Conflicting rules",
    href: "/client/rules",
    linkLabel: "Review conflicts",
    keywords: ["conflict", "contradict", "disagree", "review", "two rules", "both"],
    body: `When two rules disagree (for example "open every day" and "closed Mondays"), Pronto marks both for review and hands over any question about that topic instead of guessing. In Business rules, filter to conflicts, then edit or remove one of the rules, or keep both if they don't really disagree.`,
  },
  {
    id: "handover-rules",
    title: "Rules that tell Pronto to hand over or never say something",
    href: "/client/rules",
    linkLabel: "Open Business rules",
    keywords: ["handover", "hand over", "hand off", "stop", "don't answer", "never", "always", "refund", "complaint", "allergy", "wedding", "event", "group", "escalate", "dos", "donts", "do's and don'ts", "situation"],
    body: `Business rules can be instructions as well as facts. Add an "Always hand over ..." rule for anything you want to handle yourself, such as refunds, complaints, allergies, weddings or bookings above a group size. Add a "Never ..." rule for things Pronto must not say, such as "Never mention our sister outlet." Add them like any other rule, by typing them or in a file you upload. New businesses start with a few handover rules you can edit or delete. Questions your rules don't cover already hand over automatically, so you don't need a rule for those. Example: to stop Pronto answering refund questions, add "Always hand over refund requests; our team handles refunds."`,
  },
  {
    id: "handover-replies",
    title: "Replying when Pronto hands over",
    href: "/client/conversations?status=needs_reply",
    linkLabel: "See conversations waiting for you",
    keywords: ["reply", "respond", "waiting", "needs reply", "handed", "paused", "resume", "take over", "customer waiting", "inbox"],
    body: `When Pronto hands over, it stops replying in that conversation and lists it in Conversations as needing a reply. Reply to the customer in Instagram as you normally would. Pronto notices your reply and can help with that customer's future messages again; messages that arrived while it was paused are not replayed. For now Pronto doesn't send handover emails or messages: check Conversations in Pronto to see who is waiting.`,
  },
  {
    id: "conversations",
    title: "Reviewing conversations",
    href: "/client/conversations",
    linkLabel: "Open Conversations",
    keywords: ["conversation", "chat", "history", "transcript", "thread", "message", "what did pronto say", "review", "decision"],
    body: `Conversations lists your customer chats from connected accounts. Open one to read its messages, see why Pronto handed it over, and check which rules a reply used. If you don't like a reply, copy the conversation link and ask Pronto AI for help; it can suggest the business rule that would fix it.`,
  },
  {
    id: "brand-voice",
    title: "Brand voice: how Pronto sounds",
    href: "/client/voice",
    linkLabel: "Open Brand voice",
    keywords: ["voice", "tone", "style", "sound", "formal", "friendly", "casual", "emoji", "personality", "how it talks", "wording"],
    body: `Brand voice sets how Pronto writes: Friendly, Formal, Warm, Small text, Playful or Reassuring. Pick one and generate an AI preview to hear it. To match how you text, choose Customise my brand voice: either have a quick two-minute conversation with Pronto, or upload past chats (WhatsApp TXT/ZIP exports or screenshots). Pronto turns them into a few style notes you can edit before saving. Voice only changes wording, never facts.`,
  },
  {
    id: "connect-instagram",
    title: "Connecting Instagram and starting replies",
    href: "/client/setup",
    linkLabel: "Open setup",
    keywords: ["connect", "instagram", "account", "setup", "start", "go live", "activate", "link", "meta"],
    body: `Set up Pronto connects your Instagram professional account, asks you to review your business rules and brand voice, and lets you choose when replies start. Once you connect, Pronto checks the account and switches it on by itself; add at least one business rule, then press Start customer replies. Settings shows whether Instagram is connected and whether customer replies are on.`,
  },
  {
    id: "pause-replies",
    title: "Pausing Pronto",
    href: "/client/settings",
    linkLabel: "Open Settings",
    keywords: ["pause", "stop", "turn off", "disable", "holiday", "off"],
    body: `To stop all automatic replies, ask your Pronto contact to pause your workspace; Settings shows whether replies are on. To stop Pronto on one topic only, add an "Always hand over ..." business rule instead.`,
  },
  {
    id: "usage",
    title: "Usage and limits",
    href: "/client/settings",
    linkLabel: "Open Settings",
    keywords: ["usage", "cost", "tokens", "limit", "allowance", "how many", "billing", "price", "calls"],
    body: `Settings shows this month's delivered Pronto replies and the AI work behind them. Each workspace has a daily AI allowance that resets at midnight UTC (8am Singapore). Customer replies always keep most of it; setup work such as reading new sources can use up to its own share.`,
  },
  {
    id: "team-and-security",
    title: "Staff accounts and signing in",
    href: "/client/settings",
    linkLabel: "Open Settings",
    keywords: ["staff", "team", "invite", "user", "account", "password", "sign out", "security", "permission", "login"],
    body: `Settings lists who can use the workspace and lets you sign out of other devices. Staff need permission to manage business knowledge before they can change rules or voice; ask your Pronto contact to add or change staff access.`,
  },
  {
    id: "status",
    title: "Service status",
    href: "/client/status",
    linkLabel: "Open Service status",
    keywords: ["status", "down", "working", "broken", "health", "outage", "slow", "not replying"],
    body: `Service status shows whether Pronto's systems and your Instagram connection are working. If Pronto isn't replying, check it first: a disconnected account or a paused workspace stops replies.`,
  },
];

const tokens = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[’']/g, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP.has(t));
const STOP = new Set(["the", "and", "how", "can", "does", "what", "when", "where", "why", "for", "you", "your", "our", "with", "this", "that", "are", "pronto", "want", "from", "into", "about", "its"]);

/** Ranks guide sections for a question: keyword phrases first, then words. */
export function searchGuide(question: string, limit = 3): GuideSection[] {
  const q = question.toLowerCase().replace(/[’']/g, "");
  const words = new Set(tokens(question));
  const scored = userGuide.map((section) => {
    let score = 0;
    for (const keyword of section.keywords) {
      const k = keyword.replace(/[’']/g, "");
      if (k.includes(" ") ? q.includes(k) : words.has(k)) score += k.includes(" ") ? 4 : 3;
    }
    for (const word of tokens(section.title)) if (words.has(word)) score += 2;
    for (const word of new Set(tokens(section.body))) if (words.has(word)) score += 0.5;
    return { section, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.section);
}

/** Portal pages Pronto AI may link to. */
export const portalLinks = [
  ...new Map(userGuide.map((s) => [s.href, { href: s.href, label: s.linkLabel }])).values(),
];
export function allowedPortalHref(href: string) {
  return portalLinks.some((link) => link.href === href) || /^\/client\/conversations\/[0-9a-f-]{36}$/.test(href);
}
