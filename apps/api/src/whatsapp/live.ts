import { env } from '../env';
import type { OutgoingText, SentText, WhatsAppProvider } from './types';

/**
 * The adapter for the real WhatsApp provider. NOT WIRED: the provider has not been chosen yet. Until it is, this refuses to send anything,
 * so choosing WHATSAPP_MODE=live by mistake can never message a real person.
 *
 * To wire it: POST the text to the provider's API with WHATSAPP_API_TOKEN (and WHATSAPP_PHONE_NUMBER_ID if it uses one), send
 * `idempotencyKey` as its idempotency key, return the provider's message id as providerRef, and throw on any non-2xx.
 */
export class LiveWhatsApp implements WhatsAppProvider {
  async sendText(_m: OutgoingText): Promise<SentText> {
    if (!env().WHATSAPP_API_TOKEN) throw new Error('The WhatsApp provider is not configured (WHATSAPP_API_TOKEN)');
    throw new Error('The WhatsApp provider adapter is not wired yet');
  }
}
