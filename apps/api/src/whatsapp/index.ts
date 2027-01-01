import { env } from '../env';
import { LiveWhatsApp } from './live';
import { MockWhatsApp } from './mock';
import type { OutgoingText, SentText, WhatsAppProvider } from './types';

/** In live mode: a message the database cleared goes to Meta; every other message is answered by the mock as simulated. So live mode alone never reaches a stranger. */
export class GatedWhatsApp implements WhatsAppProvider {
  constructor(private readonly live: WhatsAppProvider, private readonly mock: WhatsAppProvider) {}
  sendText(m: OutgoingText): Promise<SentText> { return (m.allowed === true ? this.live : this.mock).sendText(m); }
}

let current: WhatsAppProvider | undefined;
/** The WhatsApp provider this deployment uses, chosen by WHATSAPP_MODE. One instance per process. */
export function getWhatsApp(): WhatsAppProvider {
  return (current ??= env().WHATSAPP_MODE === 'live' ? new GatedWhatsApp(new LiveWhatsApp(), new MockWhatsApp()) : new MockWhatsApp());
}
export const setWhatsAppForTests = (p: WhatsAppProvider | undefined) => { current = p; };
export type { WhatsAppProvider } from './types';
