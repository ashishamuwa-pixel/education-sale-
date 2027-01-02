import { env } from '../env';
import type { OutgoingText, SentText, WhatsAppProvider } from './types';

/**
 * Meta WhatsApp Cloud API. Only ever called for a message the database cleared (`allowed: true`); anything else is refused here too.
 * Errors carry the status and Meta's error code only: never the response body, the number or the token.
 * Meta has no idempotency header, so a crash between "Meta accepted it" and "the CRM wrote that down" could send that one message twice to a test number.
 */
export class LiveWhatsApp implements WhatsAppProvider {
  constructor(private readonly doFetch: typeof fetch = (...a) => fetch(...a)) {}

  async sendText(m: OutgoingText): Promise<SentText> {
    if (m.allowed !== true) throw new Error('Refused: this message is not cleared for real sending');
    const e = env();
    if (!e.WHATSAPP_API_TOKEN || !e.WHATSAPP_PHONE_NUMBER_ID) throw new Error('The WhatsApp provider is not configured (WHATSAPP_API_TOKEN, WHATSAPP_PHONE_NUMBER_ID)');
    if (m.video && !m.template) throw new Error('A video can only go in a template message');
    if (m.video && !/^https:\/\//.test(m.video.link)) throw new Error('A video address must start with https://');
    const to = m.to.replace(/\D/g, '');
    if (!/^[0-9]{8,15}$/.test(to)) throw new Error('Not a valid phone number');
    const payload = m.template
      ? { messaging_product: 'whatsapp', to, type: 'template', template: {
          name: m.template.name, language: { code: m.template.lang },
          ...(m.template.params.length || m.video ? { components: [
            ...(m.video ? [{ type: 'header', parameters: [{ type: 'video', video: { link: m.video.link } }] }] : []),
            ...(m.template.params.length ? [{ type: 'body', parameters: m.template.params.map((text) => ({ type: 'text', text })) }] : []),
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
