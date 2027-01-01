import type { EmailProvider, OutgoingEmail, SentEmail } from './types';

/** Nothing real is sent. The email is accepted and reported as simulated. */
export class MockEmail implements EmailProvider {
  async send(m: OutgoingEmail): Promise<SentEmail> { return { providerRef: `mock-email:${m.idempotencyKey}`, simulated: true }; }
}
