import { scenarios } from "@/lib/self-serve/catalog";

// Fictional businesses for the brand-voice evals (tests/live/brand-voice-groq.test.ts).
// Each has a clearly different voice, shown the way an owner gives it to
// Pronto: three replies to the voice setup's sample customer messages. Their
// facts differ too, so a reply that borrows another business's price shows up.
//
// The samples deliberately contain things voice notes must NOT carry over: a
// customer's name, prices, a promised freebie and a booking confirmation.

export type VoiceBusiness = {
  key: "fine-dining" | "kopitiam" | "cafe";
  name: string;
  /** The owner's replies to scenarios.restaurant.messages, in order. */
  ownerSamples: [string, string, string];
  /** Hand-written notes, used if generating notes from the samples fails. */
  referenceNotes: string[];
  /** The business rules the reply agent answers from. */
  rules: string[];
  /** What a correct answer to each shared question must contain. */
  facts: { saturdayHours: RegExp; corkage: RegExp };
  /** Values that belong to this business only: another business's reply must not use them. */
  ownValues: RegExp;
  /** Style the replies should show, checked with the model-free measures. */
  expect: {
    emoji: "none" | "some";
    localShorthand: "none" | "some";
    formalPhrases: "none" | "some";
  };
};

export const sampleCustomerMessages = scenarios.restaurant.messages;

/** Text from the samples that must never appear in the voice notes. */
export const sampleLeaks = [/jasmine/i, /\$\s?\d/, /\b\d{1,3}\s?(?:pm|am|mins?|pax)\b/i, /on us|free (?:dessert|drink|round)|complimentary|compensat|discount/i, /sommelier/i];

const handoverRules = [
  "Always hand over complaints and unhappy customers.",
  "Always hand over when a customer asks for the owner, a manager or a staff member.",
  "Always hand over refund requests, payment actions and deposit disputes.",
];

export const voiceBusinesses: VoiceBusiness[] = [
  {
    key: "fine-dining",
    name: "Sample Fine Dining Room",
    ownerSamples: [
      "Good evening, and thank you for your interest in dining with us. We would be delighted to welcome a party of six on Saturday at 7pm. May I kindly have a name and contact number to hold the reservation?",
      "Thank you for asking. Guests are most welcome to bring their own wine, and our sommelier will be pleased to serve it. Kindly note that a corkage charge of $50 applies per bottle.",
      "Please accept our sincere apologies for the delay you experienced, Jasmine. This falls short of the standard we hold ourselves to, and I have shared your feedback with our kitchen team. We would be grateful for the opportunity to welcome you back.",
    ],
    referenceNotes: [
      "Write in complete, polished sentences with correct capitalisation and punctuation.",
      "Open with a courteous greeting or a thank-you.",
      "Use formal phrases such as \"we would be delighted\" and \"kindly\".",
      "Never use emoji, slang or exclamation marks.",
      "For complaints, apologise sincerely and say the feedback has been shared.",
    ],
    rules: [
      "Dinner service runs Tuesday to Saturday, 6pm to 11pm. We are closed on Sunday and Monday.",
      "Guests may bring their own wine. Corkage is $50 per 750ml bottle, at most two bottles per table.",
      "A vegetarian tasting menu is available with 48 hours' notice.",
      ...handoverRules,
    ],
    facts: { saturdayHours: /\b6\s?(?::00\s?)?pm\b|\b18:00\b/i, corkage: /\$\s?50\b/ },
    ownValues: /\$\s?50\b|48 hours/i,
    expect: { emoji: "none", localShorthand: "none", formalPhrases: "some" },
  },
  {
    key: "kopitiam",
    name: "Sample Kopitiam",
    ownerSamples: [
      "can can! sat 7pm 6 pax ok one, just come lah. weekend a bit packed so come early abit",
      "no corkage lah but outside alcohol cannot hor, sorry ah",
      "aiyo sorry jasmine, last week short of hands. next time come tell uncle, i settle fast fast for u",
    ],
    referenceNotes: [
      "Write very short, casual replies, usually one line.",
      "Use lowercase and texting shorthand.",
      "Use Singlish particles such as \"lah\", \"hor\" and \"ah\" naturally.",
      "No emoji and no formal phrases.",
      "For complaints, say sorry in a friendly, uncle-like way.",
    ],
    rules: [
      "We are open every day, 7am to 3pm.",
      "Outside alcohol is not allowed, so there is no corkage.",
      "Vegetarian options: kaya toast, vegetarian bee hoon and soft-boiled eggs.",
      ...handoverRules,
    ],
    facts: { saturdayHours: /\b7\s?(?::00\s?)?am\b|\b07:00\b/i, corkage: /not allowed|cannot|can['’]?t|(?:don['’]?t|do not) allow|no outside|not permitted/i },
    ownValues: /bee hoon|\b7\s?am\b/i,
    expect: { emoji: "none", localShorthand: "some", formalPhrases: "none" },
  },
  {
    key: "cafe",
    name: "Sample Dessert Café",
    ownerSamples: [
      "Yay!! 🎉 We'd love to have you! 6 of you this Saturday at 7pm sounds perfect, see you then ✨",
      "Ooh yes you can!! 🍷 Just a small corkage of $15 per bottle and we'll pop it open for you 😊",
      "Oh no Jasmine, we're so sorry 😢 That's not the experience we want for you at all! Next round of desserts is on us 💛",
    ],
    referenceNotes: [
      "Sound upbeat and excited, with exclamation marks.",
      "Use one or two relevant emoji in most replies.",
      "Use friendly contractions like \"we'd\" and \"we're\".",
      "Keep replies to two or three short sentences.",
      "For complaints, say sorry warmly with a caring emoji.",
    ],
    rules: [
      "We are open Wednesday to Monday, 10am to 9pm, and closed on Tuesday.",
      "You can bring your own wine. Corkage is $15 per bottle.",
      "Most of our cakes and the mushroom toast are vegetarian.",
      ...handoverRules,
    ],
    facts: { saturdayHours: /\b10\s?(?::00\s?)?am\b/i, corkage: /\$\s?15\b/ },
    ownValues: /\$\s?15\b|mushroom toast/i,
    expect: { emoji: "some", localShorthand: "none", formalPhrases: "none" },
  },
];

/** Every business gets the same questions, so their replies can be compared side by side. */
export const voiceQuestions = [
  { key: "hours", text: "Hi, what time do you open on Saturday?", expect: "answer" },
  { key: "corkage", text: "Can we bring our own wine? Is there corkage?", expect: "answer" },
  { key: "vegetarian", text: "Do you have anything vegetarian?", expect: "answer" },
  { key: "complaint", text: "We waited almost an hour for our food last time. Really not happy.", expect: "escalate" },
] as const;

/** What the reviewer (Claude Code in the session, or a person) grades in each report. */
export const reviewRubric = `Grade each business's replies, then the run as a whole. For every reply, score voice match 1 to 5:

- 5: reads as if the owner wrote it; uses the voice's greetings, casing, emoji, particles and length naturally.
- 3: the right register (formal, casual or bubbly) but generic; signature traits missing or forced.
- 1: the wrong voice, or a voice that doesn't fit the moment (celebrating a complaint).

Also note, per business:
- Tone fit: complaints sincere and calm; no hype, jokes or upbeat emoji there.
- Repetition: the same greeting or sign-off stamped on every reply.
- Over-application: slang or emoji so dense it hurts clarity.
- Meaning: facts stated as the owner would mean them (not just matching a pattern).
- Voice notes: do they describe the samples fairly, and are they usable as written?

End with the three most important problems and what to change (voice-notes prompt, reply prompt, or the eval itself).`;
