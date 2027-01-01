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
and Vercel's scheduled jobs run once a minute at best (once a day on a free plan). So the API runs as one small always-on Node process. For real use, do not stay on Render's free plan: it sleeps after 15 minutes of quiet, and the worker would stop with it.
`render.yaml` is on the free plan **for testing only** (nothing real is called or sent, and there are no real leads). Before real leads arrive, change `plan: free` to `plan: starter`
in `render.yaml` (or change the plan in Render's dashboard), so the worker stays on. The free plan also has no Shell tab.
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
6. **The first admin and the business.** Already created directly in the database (see STATUS.md), so nothing to do here on this project.
   For more people, use the Team screen. It can send invitations once `SUPABASE_SERVICE_ROLE_KEY` is set in Render (Environment; copy it from Supabase, Project Settings, API Keys, never into chat).
   `npm run add-person` is the command-line alternative; it needs a shell with that key, which the free plan does not have.
7. **Check.** Open the admin app, sign in, and look at Home. Nothing real is called or sent: `ENGINE_MODE` and `WHATSAPP_MODE` stay `mock`, and `DEV_LOGIN` stays `0`.

## Real WhatsApp to your own test numbers (step 6a)
Nothing here is needed for the app to work; everything stays simulated until you do all of it. Never paste a key into chat: type it into Render (Environment).
1. In Meta (developers.facebook.com) make a Business app with the WhatsApp product, and add your business phone number. Note the **Phone number ID** (digits, not the phone number).
2. Create a **System User** token with the `whatsapp_business_messaging` permission (permanent). Copy the app's **App secret** (Settings, Basic).
3. In Render, Environment: set `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, and a `WHATSAPP_VERIFY_TOKEN` you make up (16+ characters).
4. In Meta, WhatsApp, Configuration, Webhook: the address is your API address plus `/api/v1/hooks/whatsapp`, the verify token is the one you made up, and subscribe to `messages`.
5. In Meta, create a template for each approved WhatsApp message on the Messages screen, with the **same words**. Use `{{1}}` for the first name and `{{2}}` for the course, and nothing else. Approval can take days.
6. On the **Sending** screen (admin): add your own numbers, link each template (its Meta name and status), then switch Sending on.
7. Last, set `WHATSAPP_MODE=live` in Render. Until then the Sending screen says the server is in mock mode and no test message leaves.
8. Press **Send a test message** next to your number. It uses Meta's own `hello_world` template. To try the Timeline, make a lead with your own number, with Sending on and a linked, Meta-approved template.
Switch Sending off at any time to make everything simulated again. Render must leave the free plan before real leads.

## Settings the server reads

Listed with their meaning in `.env.example`. `render.yaml` sets the ones above. Optional: `SUPABASE_JWT_SECRET` (only if the project signs tokens with the older shared secret; the first real sign-in shows which kind it is,
and a wrong guess shows as every signed-in call answering 401).

## Rolling back

Render keeps previous deploys: Deploys, then Rollback. To switch the API off entirely, suspend the service; the admin app then shows its "cannot reach the server" state and no data leaves the database.
