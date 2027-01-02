import { env } from '../env';
import type { OutgoingCarousel, OutgoingText, SentText, WhatsAppProvider } from './types';

/**
 * Meta WhatsApp Cloud API. Only ever called for a message the database cleared (`allowed: true`); anything else is refused here too.
 * Errors carry the status and Meta's error code only: never the response body, the number or the token.
 * Meta has no idempotency header, so a crash between "Meta accepted it" and "the CRM wrote that down" could send that one message twice to a test number.
 */
/** 2 to 10 cards, every card with a picture at an https address and the same number (0 to 2) of quick-reply buttons. The same rules the database applies when the carousel is saved. */
function checkCarousel(c: OutgoingCarousel) {
  if (c.cards.length < 2 || c.cards.length > 10) throw new Error('A carousel has 2 to 10 cards');
  const nb = c.cards[0]!.buttons.length;
  for (const card of c.cards) {
    if (!/^https:\/\//.test(card.imageLink)) throw new Error('A carousel picture address must start with https://');
    if (card.buttons.length > 2 || card.buttons.length !== nb) throw new Error('Every card needs the same number of buttons, at most 2');
  }
}

/** The carousel part of a template message: for each card its picture (header) and its quick-reply buttons. The card words and button labels are fixed in the template at Meta.
 *  A button's payload says which card and button was tapped ("c0b1" is the first card, the second button); the tap itself comes back through the webhook as the button's words. */
function carouselComponent(c: OutgoingCarousel) {
  return { type: 'carousel', cards: c.cards.map((card, i) => ({ card_index: i, components: [
    { type: 'header', parameters: [{ type: 'image', image: { link: card.imageLink } }] },
    ...card.buttons.map((_, j) => ({ type: 'button', sub_type: 'quick_reply', index: String(j), parameters: [{ type: 'payload', payload: `c${i}b${j}` }] })),
  ] })) };
}

export class LiveWhatsApp implements WhatsAppProvider {
  constructor(private readonly doFetch: typeof fetch = (...a) => fetch(...a)) {}

  async sendText(m: OutgoingText): Promise<SentText> {
    if (m.allowed !== true) throw new Error('Refused: this message is not cleared for real sending');
    const e = env();
    if (!e.WHATSAPP_API_TOKEN || !e.WHATSAPP_PHONE_NUMBER_ID) throw new Error('The WhatsApp provider is not configured (WHATSAPP_API_TOKEN, WHATSAPP_PHONE_NUMBER_ID)');
    if (m.video && !m.template) throw new Error('A video can only go in a template message');
    if (m.video && !/^https:\/\//.test(m.video.link)) throw new Error('A video address must start with https://');
    if (m.image && !m.template) throw new Error('A picture can only go in a template message');
    if (m.image && !/^https:\/\//.test(m.image.link)) throw new Error('A picture address must start with https://');
    if (m.image && (m.video || m.carousel)) throw new Error('A message carries a video, a carousel or a picture, only one');
    if (m.carousel && !m.template) throw new Error('A carousel can only go in a template message');
    if (m.carousel && m.video) throw new Error('A message carries a video or a carousel, not both');
    if (m.carousel) checkCarousel(m.carousel);
    const to = m.to.replace(/\D/g, '');
    if (!/^[0-9]{8,15}$/.test(to)) throw new Error('Not a valid phone number');
    const payload = m.template
      ? { messaging_product: 'whatsapp', to, type: 'template', template: {
          name: m.template.name, language: { code: m.template.lang },
          ...(m.template.params.length || m.video || m.carousel || m.image ? { components: [
            ...(m.video ? [{ type: 'header', parameters: [{ type: 'video', video: { link: m.video.link } }] }] : []),
            ...(m.image ? [{ type: 'header', parameters: [{ type: 'image', image: { link: m.image.link } }] }] : []),
            ...(m.template.params.length ? [{ type: 'body', parameters: m.template.params.map((text) => ({ type: 'text', text })) }] : []),
            ...(m.carousel ? [carouselComponent(m.carousel)] : []),
          ] } : {}) } }
      : { messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: false, body: m.body } };
    let res: Response;
    try {
      res = await this.doFetch(`https://graph.facebook.com/${e.WHATSAPP_API_VERSION}/${e.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: 'POST', headers: { authorization: `Bearer ${e.WHATSAPP_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000) });
    } catch { throw new Error('Could not reach WhatsApp'); }
    const json = (await res.json().catch(() => null)) as { messages?: { id?: unknown }[]; error?: { code?: unknown } } | null;
    if (!res.ok) throw new Error(`WhatsApp refused the message (HTTP ${res.status}${typeof json?.error?.code === 'number' ? `, code ${json.error.code}` : ''})`);
    const id = json?.messages?.[0]?.id;
    if (typeof id !== 'string' || !id) throw new Error('WhatsApp gave no message id');
    return { providerRef: id, simulated: false };
  }
}
