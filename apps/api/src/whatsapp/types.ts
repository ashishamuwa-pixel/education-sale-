/**
 * THE WhatsApp adapter: how a message leaves the CRM. One function.
 *
 *  sendText  Send one message to one number: free text, or (when `template` is set) an approved template. `idempotencyKey` is the message's id.
 *            Return the provider's own reference. Throw on any failure: the worker retries with growing waits.
 *
 * `allowed` is the database's decision that this message may really go out (switch on, number on the admin's test list, daily cap not used up).
 * A real provider must refuse anything that is not `allowed: true`; everything else is answered by the mock as simulated.
 * Replies and delivery updates come back through POST /api/v1/hooks/whatsapp (Meta) or the engine's webhook.
 */
export interface OutgoingTemplate { name: string; lang: string; params: string[] }
/** The video a template message carries in its header: a short-lived address of an approved video. Only meaningful together with `template`. */
export interface OutgoingVideo { link: string }
/** The cards of a carousel template message: each card's picture (a short-lived https address of an approved picture) and its quick-reply button labels. Only meaningful together with `template`. */
export interface OutgoingCarousel { cards: { imageLink: string; buttons: string[] }[] }
/** One picture as the header of a template message: a short-lived https address of an approved picture. */
export interface OutgoingImage { link: string }
export interface OutgoingText { idempotencyKey: string; leadId: string; to: string; body: string; allowed?: boolean; template?: OutgoingTemplate; video?: OutgoingVideo; carousel?: OutgoingCarousel; image?: OutgoingImage }
export interface SentText { providerRef: string; /** True when nothing real was sent (the mock). The message then shows "Simulated". */ simulated: boolean }
export interface WhatsAppProvider { sendText(m: OutgoingText): Promise<SentText> }
