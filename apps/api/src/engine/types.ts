import type { EngineEvent, Handoff, HandoffReceipt } from '@crm/shared';

export interface WebhookRequest {
  headers: { get(name: string): string | null };
  /** The body exactly as received: signatures are checked over these bytes. */
  rawBody: string;
}
export interface WebhookReply { status: 200 | 400 | 401 | 404 | 500 | 503; body: Record<string, unknown> }

/**
 * THE adapter. Everything the CRM knows about the automation engine is these two functions.
 *
 *  captureLead         CRM -> engine. Hand over a lead. Also how the engine hears that a person has taken over
 *                      (`control: "human"`): one function, one direction. Must be safe to call twice with the same
 *                      idempotencyKey. Throw on failure: the worker retries with growing waits.
 *  handleResultWebhook engine -> CRM. Check the sender, translate the engine's own format into EngineEvents,
 *                      and pass each to the CRM through `ingestEvent`. Reply with what the engine should be told.
 *
 * To point the CRM at the existing engine, write one class that implements this (see live.ts) and set ENGINE_MODE=live.
 */
export interface AutomationEngine {
  captureLead(handoff: Handoff): Promise<HandoffReceipt>;
  handleResultWebhook(req: WebhookRequest): Promise<WebhookReply>;
}

export type IngestResult = 'applied' | 'duplicate' | 'unmatched' | 'ignored';
export type IngestEventFn = (event: EngineEvent) => Promise<IngestResult>;
