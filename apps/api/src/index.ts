import { serve } from '@hono/node-server';
import { createApp } from './app';
import { env } from './env';
import { bolifyConfig, isConfigured, missingSettings } from './engine/bolify/client';
import { callLog } from './engine/calllog';
import { startWorker } from './worker';

serve({ fetch: createApp().fetch, port: env().PORT }, (i) => console.log(`API on http://localhost:${i.port}`));
startWorker(env().WORKER_INTERVAL_MS);

// One line at start-up saying how AI calling is set up. Setting names only, never values.
const mode = env().ENGINE_MODE;
const cfg = bolifyConfig();
callLog(mode === 'mock' ? 'warn' : 'info', 'calls.startup', {
  engineMode: mode, workerIntervalMs: env().WORKER_INTERVAL_MS, bolifyReady: mode === 'bolify' ? isConfigured(cfg) : undefined, missing: mode === 'bolify' ? missingSettings(cfg) : undefined,
  effect: mode === 'mock' ? 'AI calls are SIMULATED: no call is sent to Bolify. Set ENGINE_MODE=bolify to place real calls.' : undefined,
});
