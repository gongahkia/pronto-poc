// Simple, model-free measures of how a reply is written, for the brand-voice
// evals. They can't say whether a reply "sounds like" a business, but they
// catch the obvious misses: emoji in a formal voice, long paragraphs in a
// texting voice, or a Singlish voice that came out as standard English.

export type StyleMeasures = {
  words: number;
  sentences: number;
  wordsPerSentence: number;
  emoji: number;
  exclamations: number;
  /** Share of sentences that start with a lowercase letter, 0 to 1. */
  lowercaseStarts: number;
  /** Singlish particles and shorthand: lah, leh, lor, hor, can can, pax… */
  localShorthand: number;
  /** Formal service phrases: good evening, thank you for your…, kindly, we would be delighted, sincere… */
  formalPhrases: number;
  /** Contractions such as we'll, don't, it's. */
  contractions: number;
};

const EMOJI = /\p{Extended_Pictographic}/gu;
const LOCAL_SHORTHAND =
  /\b(?:lah|leh|lor|hor|meh|sia|ah|aiyo|aiyoh|aiyah|alamak|shiok|can can|pax|abit|ok one|got (?:one|ah)|no need lah)\b/giu;
const FORMAL_PHRASES =
  /\b(?:good (?:morning|afternoon|evening)|thank you for your|kindly|please be advised|we would be (?:delighted|pleased|grateful|happy)|sincere(?:ly)?|we regret|may i|pleased to|it would be our pleasure|we look forward to|do not hesitate|at your earliest convenience|our apologies)\b/giu;
const CONTRACTION = /\b[a-z]+['’](?:ll|re|ve|d|s|t|m)\b/giu;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/** Splits on sentence ends and line breaks; a fragment with no words is dropped. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((part) => part.trim())
    .filter((part) => /\p{L}/u.test(part));
}

export function measureStyle(text: string): StyleMeasures {
  const sentences = sentencesOf(text);
  const words = text.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  // A sentence "starts lowercase" when its first letter is lowercase, ignoring
  // leading emoji, quotes and punctuation. URLs don't count either way.
  const starters = sentences
    .filter((sentence) => !/^https?:/i.test(sentence))
    .map((sentence) => sentence.match(/\p{L}/u)?.[0])
    .filter((letter): letter is string => Boolean(letter));
  const lowercase = starters.filter((letter) => letter !== letter.toUpperCase()).length;
  return {
    words,
    sentences: sentences.length,
    wordsPerSentence: sentences.length ? words / sentences.length : 0,
    emoji: count(text, EMOJI),
    exclamations: count(text, /!/g),
    lowercaseStarts: starters.length ? lowercase / starters.length : 0,
    localShorthand: count(text, LOCAL_SHORTHAND),
    formalPhrases: count(text, FORMAL_PHRASES),
    contractions: count(text, CONTRACTION),
  };
}

export type StyleSummary = {
  replies: number;
  averageWords: number;
  averageWordsPerSentence: number;
  /** Totals across every reply. */
  emoji: number;
  exclamations: number;
  localShorthand: number;
  formalPhrases: number;
  contractions: number;
  /** Share of replies with at least one emoji, local shorthand or formal phrase. */
  repliesWithEmoji: number;
  repliesWithLocalShorthand: number;
  repliesWithFormalPhrases: number;
  averageLowercaseStarts: number;
};

/** Totals and averages over a set of replies from one business. */
export function summarizeStyle(texts: string[]): StyleSummary {
  const measures = texts.map(measureStyle);
  const n = measures.length || 1;
  const sum = (pick: (m: StyleMeasures) => number) => measures.reduce((total, m) => total + pick(m), 0);
  const share = (pick: (m: StyleMeasures) => number) => measures.filter((m) => pick(m) > 0).length / n;
  return {
    replies: measures.length,
    averageWords: sum((m) => m.words) / n,
    averageWordsPerSentence: sum((m) => m.wordsPerSentence) / n,
    emoji: sum((m) => m.emoji),
    exclamations: sum((m) => m.exclamations),
    localShorthand: sum((m) => m.localShorthand),
    formalPhrases: sum((m) => m.formalPhrases),
    contractions: sum((m) => m.contractions),
    repliesWithEmoji: share((m) => m.emoji),
    repliesWithLocalShorthand: share((m) => m.localShorthand),
    repliesWithFormalPhrases: share((m) => m.formalPhrases),
    averageLowercaseStarts: sum((m) => m.lowercaseStarts) / n,
  };
}
