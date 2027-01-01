/**
 * THE email adapter: how an email leaves the CRM. One function.
 *
 *  send  Send one email to one address. `idempotencyKey` is the email's id: the provider ignores a second request with the same key.
 *        Return the provider's own reference. Throw on any failure: the worker retries with growing waits.
 *
 * `allowed` is the database's decision that this email may really go out (switch on, address on the admin's test list, daily cap not used up).
 * A real provider must refuse anything that is not `allowed: true`; everything else is answered by the mock as simulated.
 * Delivery, bounce and spam-complaint news comes back through POST /api/v1/hooks/email.
 */
export interface OutgoingEmail {
  idempotencyKey: string; to: string; subject: string; text: string; html: string; headers: Record<string, string>; allowed?: boolean;
}
export interface SentEmail { providerRef: string; /** True when nothing real was sent (the mock). The email then shows "Simulated". */ simulated: boolean }
export interface EmailProvider { send(m: OutgoingEmail): Promise<SentEmail> }
