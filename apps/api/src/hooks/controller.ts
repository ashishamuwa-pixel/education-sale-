import type { Context } from 'hono';
import { getEngine } from '../engine';
import { handleBolifyCallback } from '../engine/bolify/callback';
import { callLog } from '../engine/calllog';
import { handleBolifyToolReport } from '../engine/bolify/tool';
import { handleEmailWebhook } from '../email/webhook';
import { handleWhatsAppWebhook, verifyWhatsAppChallenge } from '../whatsapp/webhook';

/** POST /api/v1/hooks/engine: the engine's result webhook. Public; the adapter checks the signature. Fail closed. */
export const engineWebhook = async (c: Context) => {
  const rawBody = await c.req.text();
  const reply = await getEngine().handleResultWebhook({ headers: c.req.raw.headers, rawBody });
  return c.json(reply.body, reply.status);
};

/** GET /api/v1/hooks/whatsapp: Meta's one-time check of the webhook address. */
export const whatsappVerify = (c: Context) => {
  const r = verifyWhatsAppChallenge({ mode: c.req.query('hub.mode'), token: c.req.query('hub.verify_token'), challenge: c.req.query('hub.challenge') });
  return c.text(r.text, r.status);
};

/** POST /api/v1/hooks/whatsapp: Meta's messages and delivery updates. Public; checked with the app secret. Fail closed. */
export const whatsappWebhook = async (c: Context) => {
  const rawBody = await c.req.text();
  const reply = await handleWhatsAppWebhook({ headers: c.req.raw.headers, rawBody });
  return c.json(reply.body, reply.status);
};

/** POST /api/v1/hooks/email: Resend's delivery, bounce and complaint news. Public; checked with the webhook's signing secret. Fail closed. */
export const emailWebhook = async (c: Context) => {
  const rawBody = await c.req.text();
  const reply = await handleEmailWebhook({ headers: c.req.raw.headers, rawBody });
  return c.json(reply.body, reply.status);
};

/** POST /api/v1/hooks/bolify: Bolify's own result callback. Public; checked against BOLIFY_WEBHOOK_SECRET. Fail closed. */
export const bolifyWebhook = async (c: Context) => {
  const rawBody = await c.req.text();
  const reply = await handleBolifyCallback({ headers: c.req.raw.headers, rawBody });
  callLog(reply.status === 200 ? 'info' : 'warn', 'call.webhook', { source: 'bolify-callback', http: reply.status, applied: false, note: reply.status === 200 ? 'received, not applied (format not confirmed)' : 'refused' });
  return c.json(reply.body, reply.status);
};

/** POST /api/v1/hooks/bolify-tool: the report Bolify's in-call webhook tool sends. Public; checked against BOLIFY_WEBHOOK_SECRET. Fail closed. */
export const bolifyToolWebhook = async (c: Context) => {
  const rawBody = await c.req.text();
  const reply = await handleBolifyToolReport({ headers: c.req.raw.headers, rawBody });
  return c.json(reply.body, reply.status);
};
