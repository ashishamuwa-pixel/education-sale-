/**
 * How a WhatsApp reply from a lead is read. Plain word rules, no AI: the same text always gives the same answer, and a person can
 * read every rule here. It runs only on what the lead typed, never on a person's message.
 *
 *   stop       the lead asks us to stop  -> nobody contacts them again (the safe side: when in doubt, it is a stop)
 *   no         a clear "no / not interested" -> Nurture
 *   yes        a clear yes, or a request for details -> Interested (Qualified) and a person is told
 *   automated  a shop-style auto reply ("thanks for contacting us, we will get back") -> kept, but it changes nothing
 *   unclear    anything else -> the existing rule: the follow-ups stop and a person reads it
 */
export const REPLY_KINDS = ['yes', 'no', 'stop', 'automated', 'unclear'] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];

export const REPLY_KIND_LABEL: Record<ReplyKind, string> = {
  yes: 'Said yes', no: 'Said no', stop: 'Asked to stop', automated: 'Automatic reply', unclear: 'Needs a person',
};

/** What each kind does, in the words the Timeline screen shows. */
export const REPLY_KIND_RESULT: Record<ReplyKind, string> = {
  yes: 'Moves the lead to Interested and tells the owner. Older messages stop.',
  no: 'Moves the lead to Nurture. The automatic follow-ups stop.',
  stop: 'Marks the lead "do not contact", moves it to Lost, and stops every message and call.',
  automated: 'Kept in the chat, but changes nothing: it is a machine answering, not the lead.',
  unclear: 'The automatic follow-ups stop and the owner is told to read it.',
};

const DIGITS: Record<string, string> = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };

const norm = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[‘’`´]/g, "'").replace(/[०-९]/g, (d) => DIGITS[d]!)
  .replace(/[,;:!.।]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

// \b does not work for Devanagari, so a "word" is bounded by anything that is not a letter or a number.
const word = (alts: string) => new RegExp(`(^|[^\\p{L}\\p{M}\\p{N}])(${alts})(?=$|[^\\p{L}\\p{M}\\p{N}])`, 'u');

const AUTOMATED = new RegExp(
  '(thank you|thanks|thankyou) (so much |very much )?for (contacting|connecting|reaching out|your message|messaging|getting in touch|writing|showing interest|visiting|your interest|your enquiry|your inquiry)'
  + '|(we will|we shall|we\'ll|our team will|our team shall|our executive will|our representative will) (get back|reply|respond|contact you|connect with you|call you|reach out)'
  + '|auto[- ]?(reply|response|responder)|automated (message|reply|response)|automatic (reply|response)|this is an automated'
  + '|we are (currently |right now |presently )?(closed|unavailable|away|out of office)|out of office|our (working|business|office) hours', 'u');

const STOP = word([
  'stop', 'stopp', 'unsubscribe', 'opt out', 'optout', 'remove me', 'dnd',
  'do not (?:contact|message|call|disturb|text|send)', "don't (?:contact|message|call|disturb|text|send)", 'dont (?:contact|message|call|disturb|text|send)',
  'band karo', 'band kar do', 'band kijiye', 'message band', 'msg band', 'mat bhejo', 'mat bhejna', 'disturb mat', 'call mat',
  'बंद करो', 'बंद कर दो', 'बंद करें', 'मैसेज बंद', 'मत भेजो', 'मत भेजना', 'परेशान मत', 'बंद करा', 'पाठवू नका', 'थांबवा', 'त्रास देऊ नका',
].join('|'));

const REFUSAL = new RegExp(
  '^(i am |im |i m |i\'m )?(no|nope|nahi|nahin|nai|no thanks|no thank you|not interested|nahi chahiye|nahin chahiye|mujhe nahi chahiye|interested nahi hu|interested nahi hoon|mujhe interest nahi hai'
  + '|नहीं|नही|नहीं चाहिए|नही चाहिए|रुचि नहीं|इंटरेस्टेड नहीं|नाही|नको|मला नको|इच्छा नाही)( (thanks|thank you|sir|madam|ji))?$', 'u');
const NEGATION = word("not|no|nahi|nahin|nai|nope|don't|dont|never|can't|cant|cannot|isn't|isnt|won't|wont|wrong|नहीं|नही|नाही|नको");
const INTERESTED = word([
  'yes', 'yess', 'yep', 'yeah', 'y', 'ya', 'haan', 'han', 'haa', 'ha', 'haan ji', 'ji haan', 'ji', 'interested', 'i am interested', 'im interested', 'tell me more', 'send details', 'send me details',
  'share details', 'details', 'more info', 'more information', 'information', 'know more', 'call me', 'please call', 'call karo', 'call kijiye', 'fees', 'fee', 'fees kitni', 'price', 'pricing', 'cost', 'how much', 'kitna',
  'register', 'join', 'admission', 'batch',
  'हाँ', 'हां', 'हा', 'जी', 'जी हाँ', 'जी हां', 'होय', 'हो', 'इंटरेस्टेड', 'रुचि है', 'जानकारी', 'डिटेल', 'कॉल करो', 'फीस', 'कितना', 'माहिती', 'फी', 'किती',
].join('|'));

/** Reads one reply. Always returns one of REPLY_KINDS. */
export function classifyReply(text: string): ReplyKind {
  const raw = String(text ?? ''); const t = norm(raw);
  if (!t) return 'unclear';
  if (AUTOMATED.test(t)) return 'automated';
  if (STOP.test(t)) return 'stop';
  if (t.length <= 50 && !t.includes('?') && REFUSAL.test(t)) return 'no';
  if (t.length <= 60 && !/(https?:\/\/|www\.)/i.test(raw) && !NEGATION.test(t) && INTERESTED.test(t)) return 'yes';
  return 'unclear';
}
