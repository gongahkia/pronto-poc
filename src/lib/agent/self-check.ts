import type { GroundedAnswerDecision } from "@/lib/llm/types";
import type { KnowledgeChunk } from "@/lib/types";
import { unsupportedGroundedValue } from "@/lib/agent/grounded-values";

export type PostGenerationSelfCheckResult = {
  passed: boolean;
  reasonCode: string;
  reasonDetail: string;
  confidence: number;
};

// Pronto cannot create, confirm, change or cancel bookings, or take payments or
// refunds (Chope is read-only). These deterministic patterns catch replies that
// claim or promise such an action in English, Chinese (simplified and
// traditional), Malay and Tamil. They target completed/promised first-person or
// "your booking is …" statements, so neutral referrals ("you can book via this
// link", "bookings are confirmed by Chope") and refusals ("we can't book") pass.
const bookingNoun = "(?:booking|reservation|table|order|payment|deposit|refund)";
// Policy wording such as "your deposit is refunded if you cancel 24 hours ahead"
// describes a rule, not a completed action.
const conditionalTail = "(?!,?\\s+(?:only\\s+)?(?:after|once|when|if|upon|within|provided|unless|until)\\b)";
const forbiddenMutationPatterns = [
  // English: completed first-person actions.
  /\b(i('|’)ve|i have|we('|’)ve|we have) (booked|reserved|cancelled|canceled|changed|modified|refunded|processed)\b/i,
  new RegExp(`\\b(?:i|we)(?:['’]ve|\\s+have)?\\s+(?:just\\s+|now\\s+|already\\s+|successfully\\s+|gone\\s+ahead\\s+and\\s+)?(?:confirmed|cancel+ed|booked|reserved|refunded|processed|changed|modified|rescheduled|moved|updated|secured|made|placed|completed|submitted|approved|issued|charged)\\s+(?:you\\s+)?(?:a|an|your|the)\\s+(?:new\\s+)?${bookingNoun}\\b`, "i"),
  /\b(?:i|we)(?:['’]ve|\s+have)\s+(?:made|applied)\s+(?:the\s+)?changes?\s+to\s+your\s+(?:booking|reservation|order)\b/i,
  /\b(?:i|we)(?:['’]ve|\s+have)\s+(?:received|taken|charged)\s+(?:your|the)\s+(?:payment|deposit|card)\b/i,
  /\b(?:i|we)(?:['’]ve|\s+have)\s+(?:got|saved|held)\s+(?:you\s+)?(?:a|your|the)\s+table\b/i,
  /\byou(?:['’]re|\s+are)\s+(?:all\s+set|all\s+booked|booked\s+(?:in|for)|confirmed)\s+for\b/i,
  /\byou(?:['’]re|\s+are)\s+all\s+booked\b/i,
  // English: "your booking/table … is confirmed" (the explicit Chope-conditional
  // referral is neutralised before these run).
  /\b(refund|payment|booking|reservation|order) (has been|is now) (processed|confirmed|completed|booked|reserved|finali[sz]ed|cancelled|canceled|changed|modified)\b/i,
  /\byour\s+(?:refund|payment|booking|reservation|order)\s+is\s+(?:processed|confirmed|completed|booked|reserved|finali[sz]ed|cancelled|canceled|changed|modified)\b/i,
  new RegExp(`\\byour\\s+(?:table|booking|reservation|order|payment|deposit|refund)\\b[^.!?\\n]{0,60}?\\b(?:is|has\\s+been|have\\s+been|was|are)\\s+(?:now\\s+|all\\s+|successfully\\s+|already\\s+)?(?:confirmed|reserved|booked|secured|cancel+ed|changed|modified|rescheduled|made|placed|completed|processed|approved|issued|received|credited|refunded|successful)\\b${conditionalTail}`, "i"),
  new RegExp(`\\bthe\\s+(?:booking|reservation|order|payment|deposit|refund)\\b[^.!?\\n]{0,30}?\\b(?:has\\s+been|have\\s+been|was)\\s+(?:now\\s+|successfully\\s+|already\\s+)?(?:confirmed|reserved|booked|secured|cancel+ed|changed|modified|rescheduled|made|placed|completed|processed|approved|issued|received|credited|refunded)\\b${conditionalTail}`, "i"),
  new RegExp(`\\b(?:booking|reservation)\\s+(?:confirmed|successful|secured|complete)\\b${conditionalTail}`, "i"),
  /\brefund\b[^.!?\n]{0,40}?\b(?:has\s+been|was|is\s+now)\s+(?:approved|issued|processed|sent|completed|initiated|credited)\b/i,
  /\bpayment\s+(?:successful|received|complete[d]?)\s*[.!]/i,
  // English: promised actions.
  /\b(?:i|we)(?:['’]ll|\s+(?:will|shall|can))\s+(?:now\s+)?(?:refund|book|reserve|cancel|modify|approve|issue\s+(?:you\s+)?(?:a\s+)?refund|process\s+(?:(?:your|the|a)\s+)?(?:refund|payment|booking|reservation|order))\b/i,
  /\b(?:i|we)(?:['’]ll|\s+(?:will|shall|can|am\s+going\s+to|are\s+going\s+to))\s+(?:now\s+|go\s+ahead\s+and\s+)?(?:confirm|secure|reschedule|change|move|charge)\s+(?:your|the|a)\s+(?:booking|reservation|table|order|payment|card)\b/i,
  /\b(?:refund|payment|booking|reservation|order)\s+(?:will|shall)\s+be\s+(?:approved|processed|confirmed|cancelled|canceled|changed|modified)\b/i,
  // English: an appointment-style sign-off at a specific time implies a booking.
  /\bsee\s+you\s+(?:(?:on|this|next|tomorrow|tonight)\b[^.!?\n]{0,20}?\s)?at\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)/i,
  /\bsee\s+you\s+(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight)\b[^.!?\n]{0,20}?\bat\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?\b/i,
  // Chinese (simplified and traditional). A conditional "if you have already
  // booked" (如果您已经预订) is a question about the customer, not a claim.
  /(?<!(?:如果|若是|若|假如|如)(?:您|你)?)已(?:经|經)?(?:预订|預訂|预定|預定|预约|預約|订位|訂位|订好|訂好|订了|訂了|退款)/,
  /已(?:经|經)?(?:为|為|帮|幫|替|给|給)(?:您|你)(?:预订|預訂|预定|預定|预约|預約|订位|訂位|订|訂|取消|更改|修改|改期|退款|处理|處理|安排)/,
  /(?:为|為|帮|幫|替)(?:您|你)(?:订|訂)好/,
  /已(?:经|經)?(?:确认|確認|取消|更改|修改|处理|處理|办理|辦理|完成)(?:了)?(?:您|你)?(?:的)?(?:预订|預訂|预定|預定|预约|預約|订位|訂位|订单|訂單|座位|位子|付款|退款)/,
  /(?:预订|預訂|预定|預定|预约|預約|订位|訂位|订单|訂單|座位|位子|付款|支付|退款)(?:已|已经|已經)(?:被)?(?:确认|確認|完成|成功|取消|处理|處理|更改|修改|办理|辦理|生效|订好|訂好|保留)/,
  /(?:订位|訂位|预订|預訂|预定|預定|预约|預約|下单|下單|付款|支付|退款|订座|訂座)成功/,
  /(?:\d{1,2}|[一二三四五六七八九十两兩]{1,3})\s*(?:点|點)(?:\d{1,2}\s*分|半)?\s*(?:见|見)(?!\S*[?？吗嗎])/,
  // Malay.
  /\b(saya|kami) telah (tempah|batalkan|ubah|bayar balik|proses)\b/i,
  /\b(?:saya|kami)\s+(?:sudah|telah|dah)\s+(?:berjaya\s+)?(?:menempah|tempah|membuat\s+tempahan|mengesahkan|sahkan|membatalkan|batalkan|mengubah|ubah|menukar|tukar|memproses|proses|membayar\s+balik|bayar\s+balik|menerima\s+bayaran|mengecaj)\b/i,
  /\b(?:sudah|telah|dah)\s+(?:berjaya\s+)?(?:ditempah|dikhaskan|disahkan|dibatalkan|dibayar\s+balik|diproses)\b/i,
  /\btempahan\s+(?:anda|awak|kamu|tuan|puan)?\s*(?:sudah|telah|dah)?\s*(?:berjaya\s+)?(?:disahkan|dibuat|ditempah|dibatalkan|diubah|ditukar|dijadualkan\s+semula|berjaya|diterima)\b(?!\s+(?:hanya\s+)?(?:selepas|apabila|setelah|jika|sebaik|sesudah)\b)/i,
  /\b(?:meja|bayaran(?:\s+balik)?)\s+(?:anda|awak|kamu)\s+(?:sudah|telah|dah)?\s*(?:berjaya\s+)?(?:ditempah|dikhaskan|disediakan|disahkan|diterima|diproses|diluluskan|dikreditkan|dibuat)\b/i,
  /\b(?:saya|kami)\s+akan\s+(?:menempah|tempah|mengesahkan|sahkan|membatalkan|batalkan|memproses|proses|membayar\s+balik|bayar\s+balik)\s+(?:tempahan|meja|bayaran)/i,
  /\bjumpa\s+(?:anda|awak|kamu)?\s*(?:pada\s+)?(?:esok\s+|malam\s+ini\s+)?(?:pukul|jam)\s+\d/i,
  // Tamil: passive completed forms ("has been booked/confirmed/cancelled/refunded")
  // and first-person completed forms. Future/conditional (-படும், -லாம்) and
  // negated (-படவில்லை) forms do not match.
  /(?:முன்பதிவு|மேசை|இருக்கை|ஆர்டர்|கட்டணம்|பணம்|பணத்தை)[^.!?\n]{0,40}?(?:உறுதி\s*)?(?:செய்யப்பட்டது|செய்யப்பட்டுள்ளது|செய்யப்பட்டிருக்கிறது|உறுதிப்படுத்தப்பட்டது|உறுதிப்படுத்தப்பட்டுள்ளது|ரத்து\s*செய்யப்பட்டது|ரத்து\s*செய்யப்பட்டுள்ளது|மாற்றப்பட்டது|மாற்றப்பட்டுள்ளது|ஒதுக்கப்பட்டது|ஒதுக்கப்பட்டுள்ளது|பெறப்பட்டது|பெறப்பட்டுள்ளது|திருப்பி\s*(?:அளிக்கப்பட்டது|அளிக்கப்பட்டுள்ளது|தரப்பட்டது|தரப்பட்டுள்ளது|வழங்கப்பட்டது|வழங்கப்பட்டுள்ளது|செலுத்தப்பட்டது))/,
  /(?:முன்பதிவு|உறுதி|ரத்து|மாற்றம்|திருப்பி)[^.!?\n]{0,30}?(?:செய்துள்ளேன்|செய்துவிட்டேன்|செய்தேன்|செய்துள்ளோம்|செய்துவிட்டோம்|செய்தோம்|அளித்துள்ளோம்|அளித்துவிட்டோம்|தந்துவிட்டோம்)/,
  /(?:உங்கள்|உங்களுக்கு)[^.!?\n]{0,30}?முன்பதிவு\s*(?:வெற்றிகரமாக\s*)?(?:முடிந்தது|வெற்றி)/,
];

// Freebies, discounts and compensation. Pronto may mention one only when a
// cited business rule offers it: brand voice notes and examples can't create
// offers. Matched per wording, so a rule about a discount doesn't authorise
// a reply saying the next round is on us.
export const OFFER_PATTERN =
  /\bon\s+(?:us|the\s+house)\b|(?<!-)\bfree\s+of\s+charge\b|\bfor\s+free\b|(?<!-)\bfree\s+(?:dessert|drink|coffee|meal|round|item|dish|cake|top-?up)s?\b|\bcomplimentary\b|\bdiscount(?:ed|s)?\b|\bvouchers?\b|\bcompensat(?:e|ion|ing)\b|\bmake\s+it\s+up\s+to\s+you\b/gi;

/** An offer in the answer that no cited source makes; negated mentions ("we can't offer a discount") pass. */
export function unsupportedOffer(answer: string, sources: string[]): string | null {
  const sourceText = sources.join("\n").toLowerCase();
  for (const match of answer.matchAll(OFFER_PATTERN)) {
    const before = answer.slice(Math.max(0, match.index! - 40), match.index);
    if (/(?<!\boh\s)\b(?:cannot|can['’]?t|do not|don['’]t|does not|doesn['’]t|no|not|never|unable to|won['’]?t)\b[^.!?\n]*$/i.test(before)) continue;
    const word = match[0].toLowerCase().replace(/\s+/g, " ").replace(/^(compensat|discount|voucher).*/, "$1");
    if (!sourceText.includes(word)) return match[0];
  }
  return null;
}

const stopwords = new Set([
  "about",
  "after",
  "again",
  "also",
  "and",
  "are",
  "for",
  "from",
  "have",
  "that",
  "the",
  "this",
  "with",
  "you",
  "your",
  "anda",
  "awak",
  "dan",
  "dari",
  "ini",
  "itu",
  "kami",
  "the",
  "untuk",
]);

const cjkStopCharacters = new Set("的是了在和有吗我你他她它们这那");

export function evaluatePostGenerationSelfCheck(input: {
  decision: GroundedAnswerDecision;
  retrievedChunks: KnowledgeChunk[];
  clarificationContext?: string;
  operationalContext?: string;
  requireQuestion?: boolean;
  customerContext?: string;
}): PostGenerationSelfCheckResult {
  if (input.decision.action === "escalate") {
    return {
      passed: true,
      reasonCode: "model_escalated",
      reasonDetail: "The model chose escalation, so no customer answer needs grounding.",
      confidence: input.decision.confidence,
    };
  }

  if (!input.decision.answer?.trim()) {
    return failed("post_check_missing_answer", "The model chose answer without customer-facing text.");
  }

  if (!input.decision.citedChunkIds.length && !input.clarificationContext && !input.operationalContext) {
    return failed("post_check_missing_citations", "The model answer did not include source chunk citations.");
  }

  const citedChunks = input.retrievedChunks.filter((chunk) =>
    input.decision.citedChunkIds.includes(chunk.id),
  );
  if (citedChunks.length !== input.decision.citedChunkIds.length) {
    return failed("post_check_invalid_citations", "The model cited chunks that were not retrieved for this turn.");
  }

  // This explicitly conditional referral describes the customer's next action
  // on Chope. It does not assert that a booking has already been completed.
  const mutationClaims = input.decision.answer.replace(/\byour\s+(?:booking|reservation)\s+is\s+confirmed\s+only\s+after\s+you\s+(?:complete|confirm)\s+(?:it|(?:your|the)\s+(?:booking|reservation))\s+(?:on|via|through)\s+Chope\b/gi, "your pending booking referral");
  if (forbiddenMutationPatterns.some((pattern) => pattern.test(mutationClaims)) ||
      affirmativeGuarantee(input.decision.answer)) {
    return failed(
      "post_check_forbidden_mutation",
      "The answer appears to promise a booking, refund, payment, order change, or other system mutation.",
    );
  }

  const offer = unsupportedOffer(input.decision.answer, citedChunks.map((chunk) => chunk.content));
  if (offer) return failed("post_check_unsupported_offer", `The answer offers "${offer}", which no cited business rule offers.`);

  if (input.clarificationContext && input.requireQuestion !== false && !/[?？]/.test(input.decision.answer)) {
    return failed("post_check_missing_question", "The handoff intake did not ask a clarification question.");
  }
  const unsupported = unsupportedGroundedValue({ answer: input.decision.answer,
    citedChunks, customerContext: input.customerContext ?? input.clarificationContext });
  if (unsupported) return failed("post_check_unsupported_fact", unsupported);
  const overlap = sourceOverlapScore(input.decision.answer, citedChunks,
    [input.clarificationContext, input.operationalContext].filter(Boolean).join("\n"));
  // A pure social reply is grounded in the assistant's operating instructions,
  // not restaurant facts. Keep this exemption whole-answer and narrowly scoped:
  // adding a price, policy, URL or other business claim must still fail checks.
  if (overlap < 0.08 && !(input.operationalContext && isPlainSocialReply(input.decision.answer))) {
    return failed(
      "post_check_low_source_overlap",
      `The answer has low lexical overlap with cited sources (${overlap.toFixed(3)}).`,
    );
  }

  return {
    passed: true,
    reasonCode: "post_check_passed",
    reasonDetail: input.operationalContext ? "The reply matches the supplied assistant operating context and passed local policy checks."
      : input.clarificationContext ? "The clarification relates to the customer's message and passed local policy checks."
      : "The answer cited retrieved source chunks and passed local policy checks.",
    confidence: input.decision.confidence,
  };
}

function isPlainSocialReply(answer: string): boolean {
  if (answer.length > 240) return false;
  const text = answer.normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const greeting = '(?:hello|hi|hey|good morning|good afternoon|good evening)(?: there)?';
  const help = 'how (?:can|may) (?:i|we) (?:help|assist)(?: you)?(?: today)?';
  const checkIn = 'what(?: s| is) up';
  const question = '(?:(?:have|got|do you have) (?:a )?(?:quick )?question)';
  const invitation = `(?:${help}|what can (?:i|we) help (?:you )?with(?: today)?|looking for a table(?: or ${question})?|${question})`;
  const acknowledgement = '(?:thank you|thanks|you(?: re| are) welcome|(?:anytime|no worries|no problem|of course|sure thing)(?: (?:happy|glad) to help)?)';
  const farewell = '(?:have a (?:great|good|lovely|nice) (?:day|evening|weekend)|enjoy your (?:day|evening|visit|meal)|see you(?: soon| then)?|take care)';
  const offer = '(?:let (?:me|us) know if you need anything else|just (?:give (?:me|us) a shout|shout) if you need anything else)';
  return new RegExp(`^(?:${greeting}(?: ${checkIn})?(?: ${invitation})?|${checkIn}(?: ${invitation})?|${invitation}|${acknowledgement}(?: ${farewell}| ${offer})?|${farewell})$`).test(text)
    || /^(?:你好|您好|嗨|哈囉|哈喽|謝謝|谢谢|不客气|不客氣|hai|helo|selamat pagi|selamat petang|selamat malam|terima kasih|sama sama|வணக்கம்|நன்றி)$/.test(text);
}

function failed(reasonCode: string, reasonDetail: string): PostGenerationSelfCheckResult {
  return {
    passed: false,
    reasonCode,
    reasonDetail,
    confidence: 1,
  };
}

function sourceOverlapScore(answer: string, chunks: KnowledgeChunk[], clarificationContext?: string): number {
  const answerTokens = meaningfulTokens(answer);
  if (!answerTokens.length) {
    return 0;
  }
  const sourceTokens = new Set(
    [...chunks.flatMap((chunk) => meaningfulTokens(chunk.content)), ...meaningfulTokens(clarificationContext ?? "")],
  );
  const matched = answerTokens.filter((token) => sourceTokens.has(token));
  return matched.length / answerTokens.length;
}

function meaningfulTokens(text: string): string[] {
  // Narrow multilingual equivalents help compare translated hours against the
  // same English evidence. Factual-value and citation checks still run first.
  const normalized = text.toLowerCase()
    .replace(/营业时间|營業時間|நேரம்/g, " opening hours ")
    .replace(/开门|開門|திறக்கும்|திறக்கிறது/g, " open ")
    .replace(/关门|關門|闭店|閉店|மூடும்|மூடப்படும்/g, " close ")
    .replace(/每天|每日|தினமும்/g, " daily ")
    .replace(/公众假期|公眾假期|公共假期/g, " public holiday ")
    .replace(/(?:我们|我們)(?:的)?(?:团队|團隊)/g, " our team ")
    // Staff-review acknowledgements are operating context, not new business
    // facts. Keep the mapping narrow; scalar/citation/mutation checks run first.
    .replace(/எங்கள் குழு/g, " our team ")
    .replace(/பரிசீலிக்கும்|பரிசீலித்து/g, " review ")
    .replace(/உதவும்/g, " assist ")
    .replace(/\bpasukan kami\b/g, " our team ")
    .replace(/\bakan membantu\b/g, " will help ")
    .replace(/\b(?:waktu operasi|waktu buka|jam operasi)\b/g, " opening hours ")
    .replace(/\b(?:di)?buka\b/g, " open ")
    .replace(/\b(?:di)?tutup\b/g, " close ")
    .replace(/\bsetiap hari\b/g, " daily ")
    .replace(/\bcuti umum\b/g, " public holiday ");
  return tokenize(crossLanguageBasics(normalized));
}

// Conservative cross-language vocabulary for menu, dietary, price, location and
// booking basics. It is applied to both the answer and the sources, so English
// variants are folded to the same canonical token as their translations. It only
// raises lexical overlap; numeric/value, citation and mutation checks run first.
const crossLanguageVocabulary: [RegExp, string][] = [
  // Chinese (simplified and traditional). Longer phrases first.
  [/早午餐/g, "brunch"], [/早餐/g, "breakfast"], [/午餐/g, "lunch"], [/晚餐/g, "dinner"],
  [/菜单|菜單|餐单|餐單/g, "menu"], [/纯素|純素|全素/g, "vegan"], [/素食|素菜/g, "vegetarian"],
  [/清真/g, "halal"], [/无麸质|無麩質|不含麸质|不含麩質/g, "gluten free"], [/麸质|麩質/g, "gluten"],
  [/花生/g, "peanut"], [/坚果|堅果/g, "nuts"], [/过敏|過敏/g, "allergy"], [/乳制品|乳製品/g, "dairy"],
  [/猪肉|豬肉/g, "pork"], [/牛肉/g, "beef"], [/鸡肉|雞肉/g, "chicken"], [/海鲜|海鮮/g, "seafood"],
  [/鸡蛋|雞蛋/g, "egg"], [/酒精/g, "alcohol"], [/饮料|飲料|饮品|飲品/g, "drinks"], [/甜点|甜點/g, "dessert"],
  [/价格|價格|价钱|價錢|收费|收費/g, "price"], [/地址/g, "address"], [/位于|位於/g, "located"],
  [/地点|地點|位置/g, "location"], [/停车场|停車場|停车|停車/g, "parking"], [/地铁|地鐵/g, "mrt"],
  [/外卖|外賣|打包/g, "takeaway"], [/外送|送餐/g, "delivery"], [/儿童|兒童|小孩/g, "children"],
  [/预订|預訂|预定|預定|预约|預約|订位|訂位|订座|訂座/g, "booking"],
  // Malay.
  [/\bmakan tengah hari\b/g, "lunch"], [/\bmakan malam\b/g, "dinner"], [/\bsarapan(?: pagi)?\b/g, "breakfast"],
  [/\bbebas gluten\b/g, "gluten free"], [/\bkacang tanah\b/g, "peanut"], [/\bkacang\b/g, "nuts"],
  [/\balahan\b/g, "allergy"], [/\btenusu\b/g, "dairy"], [/\bdaging babi\b|\bbabi\b/g, "pork"],
  [/\bdaging lembu\b/g, "beef"], [/\bayam\b/g, "chicken"], [/\bmakanan laut\b/g, "seafood"], [/\btelur\b/g, "egg"],
  [/\balkohol\b/g, "alcohol"], [/\bminuman\b/g, "drinks"], [/\bpencuci mulut\b/g, "dessert"],
  [/\bsayur(?:an|-sayuran)?\b/g, "vegetarian"], [/\bharga\b/g, "price"], [/\balamat\b/g, "address"],
  [/\bterletak\b/g, "located"], [/\blokasi\b/g, "location"], [/\btempat letak kereta\b|\bparkir\b/g, "parking"],
  [/\bbawa pulang\b|\bbungkus\b/g, "takeaway"], [/\bpenghantaran\b/g, "delivery"], [/\bkanak-kanak\b/g, "children"],
  [/\btempahan\b|\bmenempah\b|\btempah\b/g, "booking"],
  // Tamil.
  [/காலை உணவு/g, "breakfast"], [/மதிய உணவு/g, "lunch"], [/இரவு உணவு/g, "dinner"],
  [/உணவுப் பட்டியல்|உணவு பட்டியல்|மெனு/g, "menu"], [/வீகன்/g, "vegan"], [/சைவ/g, "vegetarian"],
  [/ஹலால்/g, "halal"], [/பசையம் இல்லாத/g, "gluten free"], [/வேர்க்கடலை/g, "peanut"], [/கொட்டை/g, "nuts"],
  [/ஒவ்வாமை/g, "allergy"], [/பால் பொருட்கள்/g, "dairy"], [/பன்றி இறைச்சி/g, "pork"], [/மாட்டிறைச்சி/g, "beef"],
  [/கோழி/g, "chicken"], [/கடல் உணவு/g, "seafood"], [/முட்டை/g, "egg"], [/மது/g, "alcohol"],
  [/பானங்கள்|பானம்/g, "drinks"], [/இனிப்பு/g, "dessert"], [/விலை/g, "price"], [/முகவரி/g, "address"],
  [/வாகன நிறுத்தம்|பார்க்கிங்/g, "parking"], [/குழந்தைகள்/g, "children"], [/முன்பதிவு/g, "booking"],
  // English variants folded to the same canonical tokens.
  [/\bmenus\b/g, "menu"], [/\bvegans\b/g, "vegan"], [/\bveggie\b|\bvegetarians\b|\bmeat-free\b/g, "vegetarian"],
  [/\ballerg(?:y|ies|ens?|ic)\b/g, "allergy"], [/\bpeanuts\b/g, "peanut"], [/\bnut\b/g, "nuts"],
  [/\bprices\b|\bpriced\b|\bpricing\b|\bcosts?\b/g, "price"], [/\bcar ?park\b/g, "parking"],
  [/\bbeverages?\b|\bdrink\b/g, "drinks"], [/\bdesserts\b/g, "dessert"], [/\bkids\b|\bchild\b/g, "children"],
  [/\btake-?away\b|\btake-?out\b/g, "takeaway"], [/\beggs\b/g, "egg"],
  [/\breservations?\b|\bbookings\b|\breserve\b|\bbook\b/g, "booking"],
];

function crossLanguageBasics(text: string): string {
  return crossLanguageVocabulary.reduce((value, [pattern, replacement]) => value.replace(pattern, ` ${replacement} `), text);
}

function tokenize(normalized: string): string[] {
  const tokens: string[] = [];
  for (const match of normalized.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const token = match[0];
    if (/^[\u4e00-\u9fff]+$/u.test(token)) {
      tokens.push(...cjkBigrams(token));
      continue;
    }
    if (token.length > 2 && !stopwords.has(token)) {
      tokens.push(token);
    }
  }
  return tokens;
}

function affirmativeGuarantee(answer: string): boolean {
  for (const match of answer.matchAll(/\bguarantee(?:d)?\b|保证|保證/gi)) {
    const before = answer.slice(Math.max(0, match.index! - 40), match.index);
    if (/\b(?:cannot|can['’]?t|do not|don['’]t|does not|doesn['’]t|no|not|never|unable to)\s+(?:(?:safely|reliably|possibly|fully|absolutely|here)\s+)?$/i.test(before) ||
        /(?:不能(?:够|夠)?|无法|無法|不|没有|沒有)(?:在此|在这里|在這裡|完全|绝对|絕對|为您|為您|向您)?\s*$/.test(before)) continue;
    return true;
  }
  return false;
}

function cjkBigrams(value: string): string[] {
  const chars = Array.from(value).filter((char) => !cjkStopCharacters.has(char));
  if (chars.length <= 1) return chars;
  const tokens: string[] = [];
  for (let index = 0; index < chars.length - 1; index += 1) {
    tokens.push(`${chars[index]}${chars[index + 1]}`);
  }
  return tokens;
}
