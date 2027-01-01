import { env } from '../env';
import { LiveEmail } from './live';
import { MockEmail } from './mock';
import type { EmailProvider, OutgoingEmail, SentEmail } from './types';

/** In live mode: an email the database cleared goes to Resend; every other email is answered by the mock as simulated. So live mode alone never reaches a stranger. */
export class GatedEmail implements EmailProvider {
  constructor(private readonly live: EmailProvider, private readonly mock: EmailProvider) {}
  send(m: OutgoingEmail): Promise<SentEmail> { return (m.allowed === true ? this.live : this.mock).send(m); }
}

let current: EmailProvider | undefined;
/** The email provider this deployment uses, chosen by EMAIL_MODE. One instance per process. */
export function getEmail(): EmailProvider {
  return (current ??= env().EMAIL_MODE === 'live' ? new GatedEmail(new LiveEmail(), new MockEmail()) : new MockEmail());
}
export const setEmailForTests = (p: EmailProvider | undefined) => { current = p; };
export type { EmailProvider } from './types';
