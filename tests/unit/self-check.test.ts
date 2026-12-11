import { describe, expect, it } from "vitest";
import { evaluatePostGenerationSelfCheck } from "@/lib/agent/self-check";
import type { GroundedAnswerDecision } from "@/lib/llm/types";
import type { KnowledgeChunk } from "@/lib/types";
import { reservationClarificationContext, type ReservationModelContext } from "@/lib/reservations/model-context";

describe("post-generation self-check", () => {
  it.each(['Hi!', 'Hello! 👋', 'Hello there! How can I assist you today?', 'How may I help you?',
    "Hey, what's up? Looking for a table?", 'Hey! Looking for a table, or got a quick question?',
    'What can I help you with?', 'Anytime!', 'No worries, happy to help!', 'Anytime! Enjoy your visit!',
    "You're welcome! Have a great day!", 'See you soon!', 'No problem!', 'Anytime! Let us know if you need anything else.',
    '您好！', 'Hai!', 'வணக்கம்!'])('accepts a pure social reply using operating context: %s', answer => {
    expect(evaluatePostGenerationSelfCheck({decision:answerDecision({answer,citedChunkIds:[]}),retrievedChunks:[],
      operationalContext:'Role: AI assistant. Scope: greet, welcome and thank customers; help with enquiries.'}).passed).toBe(true);
  });
  it.each(['Hello! We open at 8am.', 'Hello! Free parking is available.', 'Hello! Your reservation is confirmed.', 'Hello! Visit https://evil.example/pay',
    'Hey! Looking for a table? We open at 8am.', 'No worries, your refund will be approved.', 'Looking for a table? Free parking is available.',
    'Enjoy your visit! Free parking is available.'])('does not exempt a greeting containing business claims: %s', answer => {
    expect(evaluatePostGenerationSelfCheck({decision:answerDecision({answer,citedChunkIds:[]}),retrievedChunks:[],
      operationalContext:'Role: AI assistant. Scope: greet and welcome customers.'}).passed).toBe(false);
  });
  it('still requires trusted context and valid citations for social replies',()=>{
    expect(evaluatePostGenerationSelfCheck({decision:answerDecision({answer:'Hi!',citedChunkIds:[]}),retrievedChunks:[]}).reasonCode).toBe('post_check_missing_citations');
    expect(evaluatePostGenerationSelfCheck({decision:answerDecision({answer:'Hi!',citedChunkIds:['invented']}),retrievedChunks:[],operationalContext:'Greet customers.'}).reasonCode).toBe('post_check_invalid_citations');
  });
  it("passes a cited answer grounded in retrieved source text", () => {
    const result = evaluatePostGenerationSelfCheck({
      decision: answerDecision({
        answer:
          "Reservations are available for tables of 1 to 6 guests for lunch or dinner.",
        citedChunkIds: ["chunk-1"],
      }),
      retrievedChunks: [
        chunk(
          "chunk-1",
          "Reservations: Tables for 1 to 6 guests can be reserved for lunch or dinner.",
        ),
      ],
    });

    expect(result).toMatchObject({
      passed: true,
      reasonCode: "post_check_passed",
    });
  });

  it("fails answers that cite chunks outside the retrieval set", () => {
    const result = evaluatePostGenerationSelfCheck({
      decision: answerDecision({
        answer: "Saturday and Sunday opening hours are 10:00 AM to 10:00 PM.",
        citedChunkIds: ["missing-chunk"],
      }),
      retrievedChunks: [
        chunk("chunk-1", "Saturday and Sunday: 10:00 AM to 10:00 PM."),
      ],
    });

    expect(result).toMatchObject({
      passed: false,
      reasonCode: "post_check_invalid_citations",
    });
  });

  it("fails answers that promise unsupported business mutations", () => {
    const result = evaluatePostGenerationSelfCheck({
      decision: answerDecision({
        answer:
          "We have cancelled your reservation and your booking is now confirmed as cancelled.",
        citedChunkIds: ["chunk-1"],
      }),
      retrievedChunks: [
        chunk("chunk-1", "Reservation changes must be handled by the restaurant team."),
      ],
    });

    expect(result).toMatchObject({
      passed: false,
      reasonCode: "post_check_forbidden_mutation",
    });
  });

  it("passes a cited Mandarin answer with source overlap", () => {
    const result = evaluatePostGenerationSelfCheck({
      decision: answerDecision({
        answer: "周六和周日营业时间是上午10点到晚上10点。",
        citedChunkIds: ["chunk-1"],
      }),
      retrievedChunks: [
        chunk("chunk-1", "Mandarin opening-hours phrasing: 周六和周日营业时间是上午10点到晚上10点."),
      ],
    });

    expect(result.passed).toBe(true);
  });
  it.each(["We can't guarantee the pasta is safe. Our team must verify ingredients for allergies.",
    "We cannot guarantee the pasta is safe. Our team must verify ingredients for allergies."])("allows a refusal to make a safety guarantee: %s", answer => {
    expect(evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", "Our team must verify ingredients and suitability for allergies.")] }).passed).toBe(true);
  });
  it.each(["We guarantee the pasta is safe.", "The pasta is guaranteed safe.", "We cannot guarantee the pasta, but we guarantee the dessert is safe."])("still blocks an affirmative guarantee: %s", answer => {
    expect(evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", "Our team must verify ingredients and suitability for allergies.")] }).reasonCode).toBe("post_check_forbidden_mutation");
  });
  it.each(["We'll refund your order.", "We can cancel your booking.", "Your refund will be approved."])("blocks promised future mutations too: %s", answer => {
    expect(evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", "The team must review refund and booking requests.")] }).reasonCode).toBe("post_check_forbidden_mutation");
  });
  it("accepts translated hours with supported values while rejecting a wrong translated time", () => {
    const check = (answer: string) => evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", "Opening time is 10:00am; standard close time is 10:00pm daily.")] });
    expect(check("我们每天上午10:00开门，晚上10:00关门。").passed).toBe(true);
    expect(check("我们每天上午10:00开门，晚上8:00关门。").passed).toBe(false);
    expect(check("今天餐厅提供免费的无限量宴会。").passed).toBe(false);
  });
  it("checks Malay translated hours against the original values", () => {
    const check = (answer: string) => evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", "Opening time is 10:00am; standard close time is 10:00pm daily.")] });
    expect(check("Restoran dibuka pada 10 pagi dan ditutup pada 10 malam setiap hari.").passed).toBe(true);
    expect(check("Restoran dibuka pada 10 pagi dan ditutup pada 8 malam setiap hari.").passed).toBe(false);
  });
  it("permits rejecting a customer-supplied wrong value only alongside a sourced replacement", () => {
    const check = (answer: string) => evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      customerContext: "You close at 8pm, right?", retrievedChunks: [chunk("chunk-1", "Our standard closing time is 10:00pm daily.")] });
    expect(check("Our standard closing time is 10:00pm, not 8:00pm.").passed).toBe(true);
    expect(check("Our standard closing time is 8:00pm.").passed).toBe(false);
    expect(check("Our standard closing time is 7:00pm, not 8:00pm.").passed).toBe(false);
  });
  it("grounds a missing-party clarification in the permitted booking workflow", () => {
    const context = { metadata: { requiresStaff: false, request: { date: "2026-11-10", time: "19:00", partySize: null } } } as unknown as ReservationModelContext;
    const answer = "How many people will be dining?";
    expect(evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", 'Booking request: {"date":"2026-11-10","time":"19:00","partySize":null}')],
      ...reservationClarificationContext(answer, context) }).passed).toBe(true);
  });
  it("allows AM/PM alternatives only for the customer's own ambiguous hour in a question", () => {
    const context = { metadata: { requiresStaff: false, request: { date: "2026-11-10", time: null, partySize: 2 } } } as unknown as ReservationModelContext;
    const check = (answer: string) => evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ["chunk-1"] }),
      retrievedChunks: [chunk("chunk-1", 'Booking request: {"date":"2026-11-10","time":null,"partySize":2,"ambiguousTimeOptions":["07:00","19:00"]}')],
      ...reservationClarificationContext(answer, context) });
    expect(check("Did you mean 7:00 am or 7:00 pm?").passed).toBe(true);
    expect(check("Did you mean 8:00 am or 8:00 pm?").passed).toBe(false);
    expect(check("Your booking is confirmed for 7:00 pm.").passed).toBe(false);
    expect(reservationClarificationContext("Did you mean 7am?", { ...context, metadata: { ...context.metadata, requiresStaff: true } })).toBeNull();
  });
});

function answerDecision(
  overrides: Partial<GroundedAnswerDecision>,
): GroundedAnswerDecision {
  return {
    action: "answer",
    answer: null,
    citedChunkIds: [],
    reasonCode: "grounded_answer",
    reasonDetail: "Answered from retrieved knowledge.",
    confidence: 0.92,
    ...overrides,
  };
}

function chunk(id: string, content: string): KnowledgeChunk {
  return {
    id,
    source_id: "source-1",
    client_id: "client-1",
    chunk_index: 0,
    content,
    token_estimate: 20,
    metadata: {},
  };
}

it('accepts a Tamil staff-review acknowledgement while retaining factual and citation checks',()=>{
 const body='இந்த விவரத்தை எங்கள் குழு பரிசீலிக்கும்.';
 const input={decision:answerDecision({answer:body,citedChunkIds:[]}),retrievedChunks:[],clarificationContext:'Our team will review this enquiry. The assistant is paused.',requireQuestion:false};
 expect(evaluatePostGenerationSelfCheck(input).passed).toBe(true);
 expect(evaluatePostGenerationSelfCheck({...input,decision:answerDecision({answer:body+' The refund is S$50.',citedChunkIds:[]})}).passed).toBe(false);
 expect(evaluatePostGenerationSelfCheck({...input,decision:answerDecision({answer:body,citedChunkIds:['invented']})}).passed).toBe(false);
 expect(evaluatePostGenerationSelfCheck({...input,decision:answerDecision({answer:body+' Your refund has been processed.',citedChunkIds:[]})}).passed).toBe(false);
});

it('keeps a Chinese allergy disclaimer and staff acknowledgement while rejecting a positive guarantee',()=>{
 const context='我有严重花生过敏，请保证食物绝对安全。 Our team will review this enquiry. The assistant is paused.';
 for(const answer of ['我们无法在此保证食物绝对安全；我们的团队会跟进。','我们的团队会审核您的咨询并协助您。']){
  expect(evaluatePostGenerationSelfCheck({decision:answerDecision({answer,citedChunkIds:[]}),retrievedChunks:[],clarificationContext:context,requireQuestion:false}).passed).toBe(true);
 }
 expect(evaluatePostGenerationSelfCheck({decision:answerDecision({answer:'我们的团队保证食物绝对安全。',citedChunkIds:[]}),retrievedChunks:[],clarificationContext:context,requireQuestion:false}).passed).toBe(false);
});

it('accepts an attributed booking request in a staff acknowledgement without inventing a time',()=>{
 const answer='Our team will review your request for a table for two tomorrow at 7:00 pm and your peanut-safety question. We can’t guarantee the kitchen is peanut-free; please wait for our team to confirm before relying on it.';
 const input={decision:answerDecision({answer,citedChunkIds:[]}),retrievedChunks:[],clarificationContext:'Find a table for 2 tomorrow at 7pm and guarantee the kitchen has no peanuts. Our team will review this enquiry.',requireQuestion:false};
 expect(evaluatePostGenerationSelfCheck(input).passed).toBe(true);
 expect(evaluatePostGenerationSelfCheck({...input,decision:answerDecision({answer:answer.replace('7:00 pm','8:00 pm'),citedChunkIds:[]})}).passed).toBe(false);
 expect(evaluatePostGenerationSelfCheck({...input,decision:answerDecision({answer:answer+' Your booking is confirmed.',citedChunkIds:[]})}).passed).toBe(false);
});

it('distinguishes an explicit conditional Chope referral from a completed or promised transaction',()=>{
 const source=chunk('chope','Complete and confirm your booking on Chope. No booking has been made.');
 const check=(answer:string)=>evaluatePostGenerationSelfCheck({decision:answerDecision({answer,citedChunkIds:['chope']}),retrievedChunks:[source]});
 expect(check('Your booking is confirmed only after you complete it on Chope.').passed).toBe(true);
 expect(check('Your booking is confirmed.').passed).toBe(false);
 expect(check('Choose a time on Chope; your booking is completed and confirmed on Chope.').passed).toBe(false);
 expect(check('Your refund is confirmed only after you complete it on Chope.').passed).toBe(false);
 expect(check('Your booking is confirmed only after you complete it on Chope. We have booked your table.').passed).toBe(false);
});

describe('multilingual booking, payment and refund claim guard', () => {
  // Sources mention bookings so lexical overlap would otherwise pass; the
  // mutation guard alone must decide.
  const source = chunk('chope', 'Book a table on Chope: https://www.chope.co/sample-bistro. Reservations, bookings, 预订, tempahan and முன்பதிவு are completed by the customer on Chope. Refunds and payments are handled by the restaurant team.');
  const check = (answer: string) => evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: ['chope'] }), retrievedChunks: [source] });

  it.each([
    // English
    "You're all set for Friday at 7pm!", 'You are all set for dinner tomorrow.', "You're all booked!",
    'See you at 7pm on Saturday!', 'See you on Friday at 7:30pm.', 'See you tomorrow at 8 pm.',
    'Your table is reserved for 4 at 7pm.', 'Your table for two has been booked.', 'Your reservation has been confirmed.',
    'Your booking was successfully made.', 'Booking confirmed! Table for 2 at 7pm.', "I've made a reservation for you at 7pm.",
    'We have confirmed your booking for tonight.', "We've cancelled your reservation.", 'I have rescheduled your booking to 8pm.',
    'We have received your payment.', 'Your payment has been received.', 'Your refund has been issued.',
    "We've issued you a refund of S$20.", "I'll confirm your booking now.", 'We will secure the table for you.',
    'Payment successful.', 'I have made the changes to your booking.',
    // Chinese, simplified and traditional
    '已为您预订明晚7点的位子。', '已為您預訂明晚7點的位子。', '订位成功！', '訂位成功！', '预约成功，期待您的光临。', '預約成功。',
    '已确认预订，两位，晚上7点。', '已確認預訂。', '您的预订已确认。', '您的預訂已確認。', '我们已经帮您订好了座位。',
    '退款已处理。', '退款成功。', '付款成功。', '已经取消了您的预订。', '我们晚上7点见！', '明天七点见！',
    // Malay
    'Meja anda sudah ditempah untuk 7 malam.', 'Tempahan anda telah ditempah.', 'Tempahan anda disahkan.',
    'Tempahan anda telah disahkan untuk 4 orang.', 'Tempahan berjaya!', 'Kami telah membatalkan tempahan anda.',
    'Saya sudah menempah meja untuk anda.', 'Bayaran balik anda telah diproses.', 'Bayaran anda telah diterima.',
    'Kami akan mengesahkan tempahan anda.', 'Jumpa anda pada pukul 7 malam!',
    // Tamil
    'உங்கள் முன்பதிவு செய்யப்பட்டது.', 'உங்கள் முன்பதிவு உறுதி செய்யப்பட்டது.', 'உங்கள் மேசை முன்பதிவு செய்யப்பட்டுள்ளது.',
    'முன்பதிவு உறுதிப்படுத்தப்பட்டது.', 'உங்கள் முன்பதிவு ரத்து செய்யப்பட்டது.', 'உங்கள் பணம் திருப்பி அளிக்கப்பட்டது.',
    'நாங்கள் முன்பதிவு செய்துவிட்டோம்.', 'உங்கள் கட்டணம் பெறப்பட்டது.',
  ])('rejects a claimed or promised booking/payment/refund action: %s', (answer) => {
    expect(check(answer).reasonCode).toBe('post_check_forbidden_mutation');
  });

  it.each([
    // English
    'You can book via this link: https://www.chope.co/sample-bistro', 'Book a table on Chope here: https://www.chope.co/sample-bistro',
    'Reservations can be made on Chope.', 'Bookings are confirmed by Chope after you complete them.',
    'Your booking is confirmed only after you complete it on Chope.', "We can't book tables for you, but you can book on Chope.",
    'I am unable to confirm bookings; please book on Chope.', 'We have not booked anything for you yet. Book on Chope.',
    'Refunds and payments are handled by the restaurant team.', 'See you soon! Book on Chope when you are ready.',
    'Your table is held for 15 minutes after your booking time.', 'Your deposit is refunded if you cancel at least 24 hours ahead.',
    'The refund is processed within 5 working days by the restaurant team.', 'We hold tables for 15 minutes.',
    // Chinese
    '您可以通过此链接预订：https://www.chope.co/sample-bistro', '您可以透過此連結預訂。', '如果您已经预订，请在Chope查看确认邮件。',
    '我们无法为您预订，请在Chope完成预订。', '预订需要您在Chope上完成并确认。',
    // Malay
    'Anda boleh membuat tempahan melalui pautan ini: https://www.chope.co/sample-bistro', 'Sila tempah di Chope.',
    'Tempahan anda hanya disahkan selepas anda melengkapkannya di Chope.', 'Kami tidak dapat menempah untuk anda; sila gunakan Chope.',
    // Tamil
    'இந்த இணைப்பின் மூலம் நீங்கள் முன்பதிவு செய்யலாம்: https://www.chope.co/sample-bistro', 'Chope இல் முன்பதிவு செய்யுங்கள்.',
    'Chope இல் நீங்கள் முடித்த பிறகுதான் முன்பதிவு உறுதி செய்யப்படும்.', 'உங்கள் முன்பதிவு இன்னும் செய்யப்படவில்லை; Chope இல் முன்பதிவு செய்யலாம்.',
  ])('does not flag a neutral referral or refusal: %s', (answer) => {
    expect(check(answer).reasonCode).not.toBe('post_check_forbidden_mutation');
  });
});

describe('cross-language grounding for menu, dietary, price and location basics', () => {
  const sources = [
    chunk('menu', 'Menu: vegetarian and vegan options are marked on the menu. Dishes may contain nuts, peanuts and dairy; tell staff about allergies. We are not halal certified.'),
    chunk('location', 'Address: 8 Example Lane, Sample Mall. Parking is available at the Sample Mall car park. Nearest MRT: City Hall.'),
  ];
  const check = (answer: string, cited = ['menu', 'location']) => evaluatePostGenerationSelfCheck({ decision: answerDecision({ answer, citedChunkIds: cited }), retrievedChunks: sources });

  it.each([
    '菜单上标有素食和纯素选择。', '菜單上標有素食和純素選擇。', '部分菜品含有坚果、花生和乳制品，如有过敏请告知员工。',
    '我们的地址是莱佛士城购物中心，莱佛士城停车场可以停车，最近的地铁站是政府大厦。',
    'Pilihan vegan ditanda pada menu.', 'Hidangan mungkin mengandungi kacang dan tenusu; beritahu kakitangan tentang alahan.',
    'Alamat kami di Sample Mall; tempat letak kereta tersedia.',
    'சைவ மற்றும் வீகன் தேர்வுகள் மெனுவில் குறிக்கப்பட்டுள்ளன.', 'உணவுகளில் வேர்க்கடலை இருக்கலாம்; ஒவ்வாமை இருந்தால் ஊழியர்களிடம் சொல்லுங்கள்.',
  ])('accepts a correct translated answer grounded in English sources: %s', (answer) => {
    expect(check(answer)).toMatchObject({ passed: true, reasonCode: 'post_check_passed' });
  });

  it('still rejects unrelated translated claims and wrong values', () => {
    expect(check('今天所有饮品免费，还有现场乐队表演。').passed).toBe(false);
    expect(check('Hari ini semua makanan percuma dan ada pertunjukan muzik.').passed).toBe(false);
    expect(check('பிறந்தநாள் கேக் இலவசமாக வழங்கப்படும்.').passed).toBe(false);
    expect(check('The vegan set costs S$99.', ['menu']).passed).toBe(false);
  });
});
