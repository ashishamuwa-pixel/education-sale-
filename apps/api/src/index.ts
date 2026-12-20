import { serve } from '@hono/node-server';
import { createApp } from './app';
import { env } from './env';

serve({ fetch: createApp().fetch, port: env().PORT }, (i) => console.log(`API on http://localhost:${i.port}`));
