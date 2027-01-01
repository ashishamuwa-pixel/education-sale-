import { describe, expect, it } from 'vitest';
import { classifyReply, REPLY_KINDS, REPLY_KIND_LABEL, REPLY_KIND_RESULT } from './replies';

const many = (kind: string, texts: string[]) => it(`reads as ${kind}: ${texts.length} examples`, () => { for (const t of texts) expect([t, classifyReply(t)]).toEqual([t, kind]); });

describe('classifyReply', () => {
  many('stop', ['STOP', 'Stop.', 'stop!!', 'Please stop messaging me', 'unsubscribe', 'Unsubscribe me', 'remove me from the list', 'do not contact me', "Don't message me again", 'dont call',
    'band karo', 'message band kar do', 'mat bhejo', 'बंद करो', 'मैसेज बंद', 'मत भेजो', 'थांबवा', 'पाठवू नका']);
  many('no', ['No', 'no.', 'Nope', 'nahi', 'No thanks', 'no thank you', 'Not interested', "I'm not interested", 'nahi chahiye', 'mujhe nahi chahiye', 'नहीं', 'नहीं चाहिए', 'नाही', 'नको', 'मला नको']);
  many('yes', ['Yes', 'yes!', 'YES', 'yess', 'haan', 'Haan ji', 'interested', 'I am interested', 'tell me more', 'send details', 'Please send me details', 'call me', 'fees?', 'what is the fee', 'how much', 'हाँ', 'हां', 'होय', 'जानकारी', 'फीस कितनी है']);
  many('automated', ['Thank you for contacting us. We will get back to you shortly.', 'This is an automated reply', 'Our team will get back to you', 'We are currently closed', 'Thanks for reaching out!']);
  many('unclear', ['', '   ', '👍', 'ok', 'Who are you?', 'I will think about it', 'not now', 'call me tomorrow? not today', 'yes but not interested', 'Can I talk to my father first', '1', '2', 'https://example.com yes']);

  it('stop wins over everything else, even inside an otherwise friendly message', () => {
    expect(classifyReply('Yes but please stop')).toBe('stop');
    expect(classifyReply('interested. Do not call me on this number')).toBe('stop');
  });
  it('a negation stops a yes word from counting', () => {
    expect(classifyReply('not interested')).toBe('no');
    expect(classifyReply('no I am not interested in details')).toBe('unclear');
    expect(classifyReply('details nahi chahiye')).toBe('unclear');
  });
  it('a long message is left to a person', () => { expect(classifyReply('yes '.repeat(40))).toBe('unclear'); });
  it('is a pure function of the text and never throws on odd input', () => {
    for (const t of ['\u0000', '𝒮𝒯𝒪𝒫', 'ＳＴＯＰ', 'x'.repeat(20000), '{first_name}']) expect(REPLY_KINDS).toContain(classifyReply(t));
    expect(classifyReply('ＳＴＯＰ')).toBe('stop');   // full-width letters count
    expect(classifyReply(undefined as unknown as string)).toBe('unclear');
  });
  it('every kind has a label and a plain-words result', () => { for (const k of REPLY_KINDS) { expect(REPLY_KIND_LABEL[k]).toBeTruthy(); expect(REPLY_KIND_RESULT[k]).toBeTruthy(); } });
});

describe('punctuation inside a reply', () => {
  it('does not hide a refusal or a yes', () => {
    expect(classifyReply('Not interested, thanks.')).toBe('no');
    expect(classifyReply('No, thank you!')).toBe('no');
    expect(classifyReply('Yes, please send details')).toBe('yes');
    expect(classifyReply('नहीं, धन्यवाद')).toBe('unclear');   // only the listed phrases count: a person reads the rest
    expect(classifyReply('Hello, stop.')).toBe('stop');
  });
});
