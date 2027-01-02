/** What GET /sending returns. Numbers arrive masked; the server never sends a full number to the browser. */
export interface TestRecipient { id: string; channel: 'whatsapp' | 'email'; masked: string; label: string; createdAt: string }
export interface TemplateLinkRow {
  id: string; name: string; stage: 'new_lead' | 'interested' | 'counselling_booked' | 'admitted'; language: 'en' | 'hi' | 'mr'; course: string | null; version: number;
  linkName: string | null; linkStatus: 'pending' | 'approved' | 'rejected' | null; linkValid: boolean | null;
  /** The message's own words (what goes before the cards), and, for a message that carries a carousel, what the Meta template has to match. */
  intro: string | null; carousel: TemplateCarousel | null;
  /** The one picture a message carries (shown as an image header at Meta), if any. */
  picture: { id: string; name: string; width: number | null; height: number | null } | null;
}
export interface TemplateCarousel {
  id: string; name: string; status: 'draft' | 'in_review' | 'approved' | 'retired'; version: number; linkedVersion: number | null;
  cards: { text: string; buttons: string[] }[]; width: number | null; height: number | null;
}

/** Meta's variables: {{1}} is the lead's first name, {{2}} the course. The CRM's own {first_name} and {course} become those two. */
export const metaWords = (text: string): string => text.replace(/\{first_name\}/g, '{{1}}').replace(/\{course\}/g, '{{2}}');

/** The picture shape in plain words, from its size: square, wide or tall. */
export function pictureShape(w: number | null, h: number | null): string {
  if (!w || !h) return 'the same shape on every card';
  const r = w / h; const shape = r > 1.05 ? 'wide' : r < 0.95 ? 'tall' : 'square';
  return `${shape} (${w} by ${h} pixels)`;
}

/** Everything the person needs to create the matching carousel template at Meta, by hand, from one approved carousel message. */
export function carouselChecklist(t: Pick<TemplateLinkRow, 'intro' | 'carousel'>): { steps: string[]; intro: string; cards: { n: number; text: string; buttons: string[] }[] } | null {
  const c = t.carousel; if (!c) return null;
  const buttons = c.cards[0]?.buttons ?? [];
  return {
    intro: metaWords(t.intro ?? ''),
    steps: [
      'At Meta (WhatsApp Manager), make a new message template. Category: Marketing. Type: Carousel.',
      `Words above the cards: the text shown below. {{1}} is the lead's first name and {{2}} is the course.`,
      `${c.cards.length} cards, each with one picture header (${pictureShape(c.width, c.height)}) and the card words shown below. Card words are fixed: no variables on the cards.`,
      buttons.length === 0 ? 'No buttons on the cards.' : `${buttons.length} quick-reply button${buttons.length === 1 ? '' : 's'} on every card: ${buttons.map((b) => `"${b}"`).join(' and ')}.`,
      'Submit it. When Meta says Approved, type the template name and choose Approved on this row, then save the link.',
    ],
    cards: c.cards.map((x, i) => ({ n: i + 1, text: x.text, buttons: x.buttons })),
  };
}

/** Everything the person needs to create the matching picture template at Meta, by hand, from one approved message that carries a picture. */
export function pictureChecklist(t: Pick<TemplateLinkRow, 'intro' | 'picture'>): { steps: string[]; intro: string } | null {
  const p = t.picture; if (!p) return null;
  return {
    intro: metaWords(t.intro ?? ''),
    steps: [
      'At Meta (WhatsApp Manager), make a new message template. Category: Marketing (or Utility, as Meta allows). Header type: Image.',
      `For the header, add a sample picture like "${p.name}" (${pictureShape(p.width, p.height)}). Every lead gets that same picture.`,
      `Words of the message: the text shown below. {{1}} is the lead's first name and {{2}} is the course.`,
      'Submit it. When Meta says Approved, type the template name and choose Approved on this row, then save the link.',
    ],
  };
}

/** A carousel message's link is out of date when the carousel changed after the template was linked (or it is not approved now). */
export const carouselOutOfDate = (t: Pick<TemplateLinkRow, 'linkName' | 'linkValid' | 'carousel'>): boolean => t.carousel !== null && t.linkName !== null && t.linkValid === false;
export interface SendingData {
  /** WhatsApp: the switch, the daily cap and what went out today. */
  enabled: boolean; enabledAt: string | null; dailyCap: number; sentToday: number;
  /** Email has its own switch, cap and count. */
  email: { enabled: boolean; enabledAt: string | null; dailyCap: number; sentToday: number };
  /** The test list holds WhatsApp numbers and email addresses together. */
  recipients: TestRecipient[]; templates: TemplateLinkRow[];
  server: { mode: 'mock' | 'live'; providerConfigured: boolean; webhookConfigured: boolean };
  emailServer: { mode: 'mock' | 'live'; providerConfigured: boolean; webhookConfigured: boolean; footerConfigured: boolean; unsubscribeConfigured: boolean };
}

/** The one line that says what "sending" really means right now. */
export function sendingState(d: Pick<SendingData, 'enabled' | 'server' | 'recipients'>): { tone: 'off' | 'simulated' | 'live'; title: string; text: string } {
  if (!d.enabled) return { tone: 'off', title: 'Off', text: 'Everything is simulated. Nothing real goes to anyone.' };
  if (d.server.mode !== 'live') return { tone: 'simulated', title: 'On, but the server is in mock mode', text: 'Nothing real can be sent yet. Set WHATSAPP_MODE=live in Render (and add the Meta settings) to let a message reach a test number.' };
  if (!d.server.providerConfigured) return { tone: 'simulated', title: 'On, but Meta is not set up', text: 'The Meta token and phone number id are missing on the server, so nothing real can be sent yet.' };
  const n = d.recipients.filter((r) => r.channel === 'whatsapp').length;
  return { tone: 'live', title: 'On: real messages to test numbers only', text: `Only the ${n} number${n === 1 ? '' : 's'} below can receive a real message. Everyone else stays simulated.` };
}

/** The one line that says what "email sending" really means right now. It lists what is still missing, so nothing has to be guessed. */
export function emailSendingState(d: Pick<SendingData, 'email' | 'emailServer' | 'recipients'>): { tone: 'off' | 'simulated' | 'live'; title: string; text: string } {
  if (!d.email.enabled) return { tone: 'off', title: 'Off', text: 'Every email is simulated. Nothing real goes to anyone.' };
  const s = d.emailServer;
  if (s.mode !== 'live') return { tone: 'simulated', title: 'On, but the server is in mock mode', text: 'Nothing real can be sent yet. Set EMAIL_MODE=live in Render (and add the email settings) to let an email reach a test address.' };
  const missing = [!s.providerConfigured && 'the Resend key and sender address', !s.footerConfigured && 'your business footer', !s.unsubscribeConfigured && 'the unsubscribe secret'].filter(Boolean) as string[];
  if (missing.length) return { tone: 'simulated', title: 'On, but email is not fully set up', text: `Missing on the server: ${missing.join(', ')}. Until then nothing real can be sent.` };
  const n = d.recipients.filter((r) => r.channel === 'email').length;
  return { tone: 'live', title: 'On: real emails to test addresses only', text: `Only the ${n} address${n === 1 ? '' : 'es'} below can receive a real email. Everyone else stays simulated.` };
}

/** How one written email is shown on a lead: what it is, and how far it got. */
export function leadEmailStatus(e: { simulated: boolean; status?: string; delivery?: string | null }): { label: string; tone: 'muted' | 'good' | 'warn' | 'bad' } {
  if (e.simulated || e.status === 'simulated' || e.status === undefined) return { label: 'Simulated', tone: 'muted' };
  if (e.delivery === 'complained') return { label: 'Reported as spam', tone: 'bad' };
  if (e.delivery === 'bounced') return { label: 'Bounced', tone: 'bad' };
  if (e.delivery === 'failed' || e.status === 'failed') return { label: 'Could not be delivered', tone: 'bad' };
  if (e.delivery === 'delivered') return { label: 'Delivered', tone: 'good' };
  if (e.status === 'sent') return { label: 'Sent', tone: 'good' };
  if (e.status === 'cancelled') return { label: 'Cancelled', tone: 'muted' };
  return { label: 'Waiting to send', tone: 'warn' };
}
