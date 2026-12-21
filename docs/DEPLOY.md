# Deploying the CRM

Three parts, each in its own place:

| Part | Where | State |
|---|---|---|
| Database and sign-in | Supabase project (eu-west-1) | Schema applied (22 migrations), no data yet |
| Admin app (the screens) | Vercel project `education-sale--admin` | Live; builds from the branch on every push |
| API server and worker | Render service `jkshah-crm-api` (this guide) | Prepared in `render.yaml`; not created yet |

The admin app passes every `/api/v1/*` call to the API server (`API_URL`), so the browser only ever talks to the admin app: no cross-site settings are needed.

## Why an always-on server (not Vercel functions)

The API has a worker that wakes every 5 seconds to hand leads to the automation engine and send queued WhatsApp messages. A lead must get its call within 2 minutes,
and Vercel's scheduled jobs run once a minute at best (once a day on a free plan). So the API runs as one small always-on Node process. Do not use Render's free plan: it sleeps after 15 minutes of quiet, and the worker would stop with it.
The server keeps its rate limit in memory, so run exactly one copy.

## Steps (about 10 minutes)

1. **Create the service.** In the Render dashboard: New, then Blueprint, connect the GitHub repository `ashishamuwa-pixel/education-sale-`, pick the branch the code is on, and accept `jkshah-crm-api`.
   Render reads `render.yaml`. It makes `CAPTURE_SECRET` and `ENGINE_WEBHOOK_SECRET` itself (random; nobody sees them) and asks you for `DATABASE_URL`.
2. **Enter the database address (the one secret you type).** In Supabase, open Connect and copy the **Session pooler** connection string (the direct address does not work from most hosts).
   It contains `[YOUR-PASSWORD]`: put the real database password in its place. If you do not know the password, reset it under Project Settings, Database.
   Paste the finished string into Render's `DATABASE_URL` box. Never paste it into chat, an email or a file in this repository.
3. **Deploy** and wait for the service to show Live. `https://<service address>/api/v1/health` should answer `{"success":true,"data":{"ok":true}}`.
4. **Point the admin app at it.** Set `API_URL` on the Vercel project to the service address (it is not a secret) and redeploy.
   Also add `PUBLIC_API_URL` (same address) in Render, so the Lead sources screen can show full capture addresses.
5. **Allow the password-link address in Supabase.** Authentication, URL Configuration, Redirect URLs: add `https://education-sale-admin-ai-crm9.vercel.app/reset-password`.
6. **Create the first admin and the business.** Add `SUPABASE_SERVICE_ROLE_KEY` in Render (Settings, Environment; copy it from Supabase, Project Settings, API Keys, never into chat).
   Then in the service's Shell tab run:
   `npm run add-person -- --email YOU@EXAMPLE.COM --name "Your Name" --role admin --business-name "JK Shah Classes"`
   The person gets an email to choose a password. With the key in place the Team screen can send invitations too.
7. **Check.** Open the admin app, sign in, and look at Home. Nothing real is called or sent: `ENGINE_MODE` and `WHATSAPP_MODE` stay `mock`, and `DEV_LOGIN` stays `0`.

## Settings the server reads

Listed with their meaning in `.env.example`. `render.yaml` sets the ones above. Optional: `SUPABASE_JWT_SECRET` (only if the project signs tokens with the older shared secret; the first real sign-in shows which kind it is,
and a wrong guess shows as every signed-in call answering 401).

## Rolling back

Render keeps previous deploys: Deploys, then Rollback. To switch the API off entirely, suspend the service; the admin app then shows its "cannot reach the server" state and no data leaves the database.
