import { env } from '../env';
import { LiveWhatsApp } from './live';
import { MockWhatsApp } from './mock';
import type { WhatsAppProvider } from './types';

let current: WhatsAppProvider | undefined;
/** The WhatsApp provider this deployment uses, chosen by WHATSAPP_MODE. One instance per process. */
export function getWhatsApp(): WhatsAppProvider {
  return (current ??= env().WHATSAPP_MODE === 'live' ? new LiveWhatsApp() : new MockWhatsApp());
}
export const setWhatsAppForTests = (p: WhatsAppProvider | undefined) => { current = p; };
export type { WhatsAppProvider } from './types';
