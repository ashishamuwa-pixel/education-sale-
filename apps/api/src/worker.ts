import { dispatchHandoffs } from './engine/dispatcher';
import { getEngine } from './engine';
import { MockEngine } from './engine/mock/engine';
import { dispatchMessages } from './whatsapp/dispatcher';
import { getWhatsApp } from './whatsapp';

/** One pass: send pending hand-offs and people's queued WhatsApp messages, then (mock only) run the simulated engine's steps that are due. */
export async function workerTick() {
  const engine = getEngine();
  const out = await dispatchHandoffs(engine);
  const messages = await dispatchMessages(getWhatsApp());
  const mockSteps = engine instanceof MockEngine ? await engine.runDue() : 0;
  return { ...out, messages, mockSteps };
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
