import { serve } from '@hono/node-server';
import { createApp } from './app';
import { env } from './env';
import { startWorker } from './worker';

serve({ fetch: createApp().fetch, port: env().PORT }, (i) => console.log(`API on http://localhost:${i.port}`));
startWorker(env().WORKER_INTERVAL_MS);
