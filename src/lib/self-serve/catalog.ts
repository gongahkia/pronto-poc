export const voicePresets = [
  {
    id: "friendly",
    name: "Friendly",
    description:
      "Upbeat and easygoing, with the odd emoji. Feels like a helpful regular staff member.",
    badge: "Recommended for cafés, retail & casual dining",
    instruction:
      "Use upbeat everyday language and occasional relevant emoji. Be helpful and conversational.",
  },
  {
    id: "formal",
    name: "Formal",
    description:
      "Polished and precise. Full sentences, no emoji. Suits fine dining and professional services.",
    badge: "Recommended for fine dining & professional services",
    instruction:
      "Use polished, precise full sentences. Be professional; avoid emoji and slang.",
  },
  {
    id: "warm",
    name: "Warm",
    description:
      "Gentle and personal. Makes every customer feel genuinely welcomed.",
    instruction:
      "Use gentle, welcoming, attentive language. Be personal without being intrusive.",
  },
  {
    id: "small",
    name: "Small text",
    description:
      "Short, casual, lowercase. Reads like the owner texting back personally.",
    badge: "Recommended for small, personal businesses",
    instruction:
      "Keep replies short and conversational, usually one or two lines. Prefer lowercase and natural texting language; preserve factual clarity and proper identifiers.",
  },
  {
    id: "playful",
    name: "Playful",
    description:
      "Fun and full of personality. Great for cafés, dessert bars and lifestyle brands.",
    instruction:
      "Use lively, playful everyday wording and occasional emoji. Keep complaints and safety matters calm, empathetic and direct.",
  },
  {
    id: "reassuring",
    name: "Reassuring",
    description:
      "Calm, patient and clear. Ideal for clinics and services where customers may feel anxious.",
    badge: "Recommended for clinics & healthcare",
    instruction:
      "Use calm, patient and clear wording. Acknowledge concerns without guaranteeing medical, service or safety outcomes.",
  },
] as const;
// Starting Do's and Don'ts for a new workspace. A question the business rules
// do not cover, or two rules that disagree, always hands over silently; these
// lines are the deliberate extras an owner can edit or remove.
export const defaultDosAndDonts = [
  "- Always hand over complaints and unhappy customers.",
  "- Always hand over when a customer asks for the owner, a manager or a staff member.",
  "- Always hand over refund requests, payment actions and deposit disputes.",
  "- Always hand over serious allergy or food-safety questions.",
].join("\n");
export const DOS_AND_DONTS_MAX = 10000;
export type Industry = "restaurant" | "dental";
export type PresetId = (typeof voicePresets)[number]["id"];
export type Voice = {
  mode: "preset" | "custom";
  preset_id: PresetId;
  custom_notes: string[];
  custom_origin?: "conversation" | "upload" | "existing";
};
export type Alerts = {
  whatsapp_enabled: boolean;
  whatsapp_number: string;
  email_enabled: boolean;
  email_address: string;
  // Platform email to verified owners on handover. Unset means the default:
  // on for private-pilot workspaces, off otherwise.
  owner_email_enabled?: boolean;
};
export const scenarios = {
  restaurant: {
    customer: "Jasmine",
    messages: [
      "Hi, can I book a table for 6 this Saturday at 7pm?",
      "Is there a corkage fee if we bring our own wine?",
      "We came last week and waited 40 mins for our mains. Pretty disappointed tbh.",
    ],
    preview: "Hi, can I change my booking to 8pm instead?",
  },
  dental: {
    customer: "Marcus",
    messages: [
      "Hi, do you have any slots for a cleaning next week? Preferably evening",
      "How much is scaling and polishing? Do you accept CHAS?",
      "My filling from last month fell out and it’s hurting. Not happy about this.",
    ],
    preview: "Can I shift my appointment to Friday?",
  },
} as const;
export function voiceInstruction(voice: Voice) {
  return voice.mode === "preset"
    ? voicePresets.find((p) => p.id === voice.preset_id)!.instruction
    : voice.custom_notes.map((note) => `- ${note}`).join("\n");
}
