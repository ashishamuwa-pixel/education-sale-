import type { CallOutcome } from '@crm/shared';
import { IST_OFFSET_MS } from '@crm/shared';

/**
 * PLACEHOLDER COPY for the mock engine, in English, Hindi and Marathi. It is made up for demos and is shown as "Simulated".
 * Real WhatsApp templates must be written and approved by the client with the WhatsApp provider. No fees, dates or claims here.
 */
export type Lang = 'en' | 'hi' | 'mr';
interface Vars { name: string; course: string | null; url: string | null; slot?: string }

const courseOr = (l: Lang, v: Vars) => v.course ?? { en: 'our courses', hi: 'हमारे कोर्स', mr: 'आमचे कोर्स' }[l];

const T: Record<Lang, {
  thankYou: (v: Vars) => string; unanswered: (v: Vars) => string; slotOffer: (v: Vars) => string; slotConfirmed: (v: Vars) => string; slotOptions: (v: Vars) => string;
  followUp: Record<number, (v: Vars) => string>; engages: string; interested: string;
}> = {
  en: {
    thankYou: (v) => `Hi ${v.name}, thank you for speaking with JK Shah Classes. ${v.url ? `Here is the brochure for ${courseOr('en', v)}: ${v.url}` : `Our counsellor will share the ${courseOr('en', v)} brochure shortly.`}`,
    unanswered: (v) => `Hi ${v.name}, we tried to call you about your enquiry but could not reach you. ${v.url ? `Here is the brochure for ${courseOr('en', v)}: ${v.url}` : `Our counsellor will share the ${courseOr('en', v)} brochure shortly.`}`,
    slotOffer: (v) => `We can book a counselling session for ${v.slot}. Reply 1 to confirm or 2 to change the slot.`,
    slotConfirmed: (v) => `Your counselling session is confirmed for ${v.slot}.`,
    slotOptions: (v) => `Another slot: ${v.slot}. Reply 1 to confirm or 2 to see another.`,
    followUp: {
      1: (v) => `Hi ${v.name}, did you get the brochure? Ask us anything here.`,
      3: (v) => `Hi ${v.name}, would you like to speak to our counsellor about ${courseOr('en', v)}?`,
      7: (v) => `Hi ${v.name}, reply here and a counsellor will call you.`,
      15: (v) => `Hi ${v.name}, a counsellor can help you pick the right course. Reply here any time.`,
      21: (v) => `Hi ${v.name}, a last check-in from JK Shah Classes. Reply here if you would like help.`,
    },
    engages: 'Can you tell me more about the course and the timings?',
    interested: 'Thanks, I am interested. Please call me.',
  },
  hi: {
    thankYou: (v) => `नमस्ते ${v.name}, JK Shah Classes से बात करने के लिए धन्यवाद। ${v.url ? `${courseOr('hi', v)} का ब्रोशर यहाँ देखें: ${v.url}` : `हमारे काउंसलर जल्द ही ${courseOr('hi', v)} का ब्रोशर साझा करेंगे।`}`,
    unanswered: (v) => `नमस्ते ${v.name}, हमने आपकी पूछताछ के बारे में कॉल करने की कोशिश की लेकिन बात नहीं हो पाई। ${v.url ? `${courseOr('hi', v)} का ब्रोशर यहाँ देखें: ${v.url}` : `हमारे काउंसलर जल्द ही ब्रोशर साझा करेंगे।`}`,
    slotOffer: (v) => `हम ${v.slot} के लिए काउंसलिंग सेशन बुक कर सकते हैं। कन्फर्म करने के लिए 1 और समय बदलने के लिए 2 भेजें।`,
    slotConfirmed: (v) => `आपका काउंसलिंग सेशन ${v.slot} के लिए कन्फर्म हो गया है।`,
    slotOptions: (v) => `एक और समय: ${v.slot}। कन्फर्म करने के लिए 1, दूसरा समय देखने के लिए 2 भेजें।`,
    followUp: {
      1: (v) => `नमस्ते ${v.name}, क्या आपको ब्रोशर मिल गया? कोई सवाल हो तो यहीं पूछें।`,
      3: (v) => `नमस्ते ${v.name}, क्या आप ${courseOr('hi', v)} के बारे में हमारे काउंसलर से बात करना चाहेंगे?`,
      7: (v) => `नमस्ते ${v.name}, यहीं जवाब दें, काउंसलर आपको कॉल करेंगे।`,
      15: (v) => `नमस्ते ${v.name}, सही कोर्स चुनने में काउंसलर मदद कर सकते हैं। कभी भी जवाब दें।`,
      21: (v) => `नमस्ते ${v.name}, JK Shah Classes की ओर से आखिरी संदेश। मदद चाहिए तो जवाब दें।`,
    },
    engages: 'क्या आप कोर्स और टाइमिंग के बारे में और बता सकते हैं?',
    interested: 'धन्यवाद, मुझे रुचि है। कृपया कॉल करें।',
  },
  mr: {
    thankYou: (v) => `नमस्कार ${v.name}, JK Shah Classes शी बोलल्याबद्दल धन्यवाद. ${v.url ? `${courseOr('mr', v)} ची माहितीपुस्तिका येथे पहा: ${v.url}` : `आमचे समुपदेशक लवकरच ${courseOr('mr', v)} ची माहितीपुस्तिका पाठवतील.`}`,
    unanswered: (v) => `नमस्कार ${v.name}, तुमच्या चौकशीबद्दल आम्ही कॉल करण्याचा प्रयत्न केला पण संपर्क होऊ शकला नाही. ${v.url ? `${courseOr('mr', v)} ची माहितीपुस्तिका येथे पहा: ${v.url}` : `आमचे समुपदेशक लवकरच माहितीपुस्तिका पाठवतील.`}`,
    slotOffer: (v) => `आम्ही ${v.slot} साठी समुपदेशन सत्र बुक करू शकतो. निश्चित करण्यासाठी 1 आणि वेळ बदलण्यासाठी 2 पाठवा.`,
    slotConfirmed: (v) => `तुमचे समुपदेशन सत्र ${v.slot} साठी निश्चित झाले आहे.`,
    slotOptions: (v) => `दुसरी वेळ: ${v.slot}. निश्चित करण्यासाठी 1, दुसरी वेळ पाहण्यासाठी 2 पाठवा.`,
    followUp: {
      1: (v) => `नमस्कार ${v.name}, तुम्हाला माहितीपुस्तिका मिळाली का? काही प्रश्न असल्यास इथेच विचारा.`,
      3: (v) => `नमस्कार ${v.name}, ${courseOr('mr', v)} बद्दल आमच्या समुपदेशकांशी बोलायला आवडेल का?`,
      7: (v) => `नमस्कार ${v.name}, इथेच उत्तर द्या, समुपदेशक तुम्हाला कॉल करतील.`,
      15: (v) => `नमस्कार ${v.name}, योग्य कोर्स निवडण्यात समुपदेशक मदत करू शकतात. केव्हाही उत्तर द्या.`,
      21: (v) => `नमस्कार ${v.name}, JK Shah Classes कडून शेवटचा संदेश. मदत हवी असल्यास उत्तर द्या.`,
    },
    engages: 'तुम्ही कोर्स आणि वेळापत्रकाबद्दल अधिक सांगू शकाल का?',
    interested: 'धन्यवाद, मला रस आहे. कृपया कॉल करा.',
  },
};

export const thankYou = (l: Lang, v: Vars, unanswered: boolean) => (unanswered ? T[l].unanswered(v) : T[l].thankYou(v));
export const slotOffer = (l: Lang, v: Vars) => T[l].slotOffer(v);
export const slotConfirmed = (l: Lang, v: Vars) => T[l].slotConfirmed(v);
export const slotOptions = (l: Lang, v: Vars) => T[l].slotOptions(v);
export const followUp = (l: Lang, day: number, v: Vars) => T[l].followUp[day]!(v);
export const leadSays = (l: Lang, kind: 'engages' | 'interested') => T[l][kind];

const SCRIPT: Record<Lang, { hello: string; ask: string; lines: Record<Exclude<CallOutcome, never>, string[]> }> = {
  en: {
    hello: 'AI: Hello {name}, this is JK Shah Classes. You enquired about {course}. Is this a good time to talk?',
    ask: 'Lead: Yes, go ahead.',
    lines: {
      interested_now: ['AI: We can arrange a session with a counsellor. Would you like that?', 'Lead: Yes, please arrange it as soon as possible.'],
      interested_later: ['AI: Would you like to speak to a counsellor?', 'Lead: I am interested, but I will decide after my exams.', 'AI: No problem, I will send the brochure on WhatsApp.'],
      callback: ['Lead: I am busy right now, please call me later.', 'AI: Sure, we will follow up.'],
      not_interested: ['Lead: I have already joined another institute.', 'AI: Understood, thank you for your time.'],
      unclear: ['Lead: Hello? The line is not clear.', 'AI: Sorry, I will send you a WhatsApp message instead.'],
      wrong_number: ['Lead: I did not enquire about anything. This is a wrong number.', 'AI: Apologies for the trouble.'],
    },
  },
  hi: {
    hello: 'AI: नमस्ते {name}, मैं JK Shah Classes से बोल रहा हूँ। आपने {course} के बारे में पूछताछ की थी। क्या अभी बात कर सकते हैं?',
    ask: 'Lead: जी, बताइए।',
    lines: {
      interested_now: ['AI: हम काउंसलर के साथ सेशन रख सकते हैं। क्या आप चाहेंगे?', 'Lead: हाँ, जितना जल्दी हो सके रखिए।'],
      interested_later: ['AI: क्या आप काउंसलर से बात करना चाहेंगे?', 'Lead: मुझे रुचि है, लेकिन परीक्षा के बाद तय करूँगा।', 'AI: ठीक है, मैं WhatsApp पर ब्रोशर भेज देता हूँ।'],
      callback: ['Lead: अभी मैं व्यस्त हूँ, बाद में कॉल कीजिए।', 'AI: ज़रूर, हम दोबारा संपर्क करेंगे।'],
      not_interested: ['Lead: मैंने दूसरे संस्थान में दाखिला ले लिया है।', 'AI: समझ गया, आपके समय के लिए धन्यवाद।'],
      unclear: ['Lead: हेलो? आवाज़ साफ़ नहीं आ रही।', 'AI: माफ़ कीजिए, मैं WhatsApp पर संदेश भेज देता हूँ।'],
      wrong_number: ['Lead: मैंने कोई पूछताछ नहीं की, यह गलत नंबर है।', 'AI: असुविधा के लिए खेद है।'],
    },
  },
  mr: {
    hello: 'AI: नमस्कार {name}, मी JK Shah Classes मधून बोलत आहे. तुम्ही {course} बद्दल चौकशी केली होती. आत्ता बोलू शकता का?',
    ask: 'Lead: हो, सांगा.',
    lines: {
      interested_now: ['AI: आपण समुपदेशकांसोबत सत्र ठरवू शकतो. आवडेल का?', 'Lead: हो, शक्य तितक्या लवकर ठरवा.'],
      interested_later: ['AI: समुपदेशकांशी बोलायला आवडेल का?', 'Lead: मला रस आहे, पण परीक्षेनंतर ठरवेन.', 'AI: ठीक आहे, मी WhatsApp वर माहितीपुस्तिका पाठवतो.'],
      callback: ['Lead: मी आत्ता व्यस्त आहे, नंतर कॉल करा.', 'AI: नक्की, आम्ही पुन्हा संपर्क करू.'],
      not_interested: ['Lead: मी दुसऱ्या संस्थेत प्रवेश घेतला आहे.', 'AI: समजले, वेळ दिल्याबद्दल धन्यवाद.'],
      unclear: ['Lead: हॅलो? आवाज स्पष्ट येत नाही.', 'AI: क्षमस्व, मी WhatsApp वर संदेश पाठवतो.'],
      wrong_number: ['Lead: मी कोणतीही चौकशी केली नाही, हा चुकीचा नंबर आहे.', 'AI: त्रासाबद्दल क्षमस्व.'],
    },
  },
};

export function transcript(l: Lang, outcome: CallOutcome, v: { name: string; course: string | null }): string {
  const s = SCRIPT[l];
  const c = v.course ?? courseOr(l, { name: v.name, course: null, url: null });
  // Someone who is busy, cannot be heard or has the wrong number never says "go ahead".
  const open = outcome === 'callback' || outcome === 'unclear' || outcome === 'wrong_number' ? [s.hello] : [s.hello, s.ask];
  return [...open, ...s.lines[outcome]].join('\n').replaceAll('{name}', v.name).replaceAll('{course}', c);
}

export const SUMMARY: Record<CallOutcome, string> = {
  interested_now: 'Interested now and asked for a counselling session as soon as possible.',
  interested_later: 'Interested, but will decide later. Brochure to be sent on WhatsApp.',
  callback: 'Busy, asked to be called back later.',
  not_interested: 'Not interested: already joined another institute.',
  unclear: 'The line was unclear; no clear answer.',
  wrong_number: 'Wrong number: did not enquire.',
};

// ── Slots: made up by the mock. A real engine would read counsellors' calendars. ──
const DAY = 86_400_000;
/** 11:00 IST the next day that is not a Sunday, after `from`. */
export function nextSlot(from: Date, hourIST = 11): Date {
  let day = Math.floor((from.getTime() + IST_OFFSET_MS) / DAY) + 1;
  if ((day + 4) % 7 === 0) day++;   // 1970-01-01 was a Thursday: (days + 4) % 7 === 0 is Sunday
  return new Date(day * DAY - IST_OFFSET_MS + hourIST * 3_600_000);
}
export const formatSlot = (d: Date) => new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(d);
