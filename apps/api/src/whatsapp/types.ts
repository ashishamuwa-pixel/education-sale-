/**
 * THE WhatsApp adapter: how a message a person wrote leaves the CRM. One function.
 *
 *  sendText  Send one free-text message to one number. `idempotencyKey` is the message's id: sending the same key twice must not
 *            deliver twice. Return the provider's own reference. Throw on any failure: the worker retries with growing waits.
 *
 * Messages automation sends (thank-you, slot offer, Day 1/3/7/15/21) are the engine's business and do not pass through here.
 * Replies from leads arrive through the engine's result webhook (`message.received`).
 */
export interface OutgoingText { idempotencyKey: string; leadId: string; to: string; body: string }
export interface SentText { providerRef: string; /** True when nothing real was sent (the mock). The message then shows "Simulated". */ simulated: boolean }
export interface WhatsAppProvider { sendText(m: OutgoingText): Promise<SentText> }
