import type { Handoff, HandoffReceipt } from '@crm/shared';
import { env } from '../env';
import { handleCanonicalWebhook } from './results';
import type { AutomationEngine, WebhookReply, WebhookRequest } from './types';

/**
 * The adapter for the existing sales automation engine. NOT WIRED: it needs the engine's API details (base URL, auth,
 * the capture request shape, how it signs result webhooks and the shape of its results). Until then it refuses to send
 * anything, so choosing ENGINE_MODE=live by mistake can never place a call or send a message.
 *
 * To wire it:
 *  1. captureLead: map `Handoff` to the engine's capture request and POST it to ENGINE_BASE_URL with ENGINE_API_KEY.
 *     Send handoff.idempotencyKey as its idempotency key. Return its reference as engineRef. Throw on any non-2xx.
 *  2. handleResultWebhook: verify the engine's signature, translate its payloads into EngineEvent (packages/shared/src/engine.ts),
 *     and call ingestEvent for each. If the engine can send our canonical shape, handleCanonicalWebhook already does all of this.
 */
export class LiveEngine implements AutomationEngine {
  async captureLead(_handoff: Handoff): Promise<HandoffReceipt> {
    if (!env().ENGINE_BASE_URL || !env().ENGINE_API_KEY) throw new Error('The live engine is not configured (ENGINE_BASE_URL and ENGINE_API_KEY)');
    throw new Error('The live engine adapter is not wired yet');
  }
  handleResultWebhook(req: WebhookRequest): Promise<WebhookReply> {
    return handleCanonicalWebhook(req);
  }
}
