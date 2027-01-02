import { dispatchHandoffs } from './engine/dispatcher';
import { getEngine } from './engine';
import { PullEngine } from './engine/pull';
import { BolifyEngine } from './engine/bolify/engine';
import { MockEngine } from './engine/mock/engine';
import { dispatchMessages } from './whatsapp/dispatcher';
import { getWhatsApp } from './whatsapp';
import { dispatchEmails } from './email/dispatcher';
import { getEmail } from './email';
import { runFlow } from './flow/controller';
import { runCampaigns } from './campaigns/controller';

/** One pass: send pending hand-offs, people's queued WhatsApp messages and the Timeline's queued emails, then (mock only) run the simulated engine's steps that are due. */
export async function workerTick() {
  const engine = getEngine();
  // In pull mode the automation team collects hand-offs itself: the worker must not take them.
  const out = engine instanceof PullEngine ? { sent: 0, failed: 0 } : await dispatchHandoffs(engine);
  const messages = await dispatchMessages(getWhatsApp());
  const emails = await dispatchEmails(getEmail());
  const mockSteps = engine instanceof MockEngine ? await engine.runDue() : 0;
  // Bolify mode: place the AI calls that are due (inside the calling window only).
  const calls = engine instanceof BolifyEngine ? await engine.dispatchDue() : { submitted: 0, failed: 0 };
  // The automation timeline (simulated in this step). A failure here never holds back the calls or messages above.
  const flow = await runFlow().catch((e) => { console.error(JSON.stringify({ level: 'error', message: 'flow: ' + (e instanceof Error ? e.message : 'unknown') })); return null; });
  // Campaigns (simulated in part 1). A failure here never holds back anything above.
  const campaigns = await runCampaigns().catch((e) => { console.error(JSON.stringify({ level: 'error', message: 'campaigns: ' + (e instanceof Error ? e.message : 'unknown') })); return null; });
  return { ...out, messages, emails, mockSteps, calls, flow, campaigns };
}

export function startWorker(intervalMs: number) {
  if (intervalMs <= 0) return () => undefined;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;   // never overlap passes
    running = true;
    try { await workerTick(); } catch (e) { console.error(JSON.stringify({ level: 'error', message: 'worker: ' + (e instanceof Error ? e.message : 'unknown') })); }
    finally { running = false; }
  }, intervalMs);
  return () => clearInterval(timer);
}
