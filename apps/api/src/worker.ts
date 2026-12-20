import { dispatchHandoffs } from './engine/dispatcher';
import { getEngine } from './engine';
import { MockEngine } from './engine/mock/engine';

/** One pass: send pending hand-offs, then (mock only) run the simulated engine's steps that are due. */
export async function workerTick() {
  const engine = getEngine();
  const out = await dispatchHandoffs(engine);
  const mockSteps = engine instanceof MockEngine ? await engine.runDue() : 0;
  return { ...out, mockSteps };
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
