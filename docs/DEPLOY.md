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

## Real email to your own test addresses (step 6b)
Nothing here is needed for the app to work; every email stays simulated until you do all of it. Never paste a key into chat: type it into Render (Environment).
1. Make a free account at resend.com. Under **Domains**, add the domain you will send from (for example `jkshahclasses.com`) and add the DNS records Resend shows you (SPF and DKIM) where your domain's DNS is managed. Wait until Resend says **Verified**. Without this, mail is likely to land in spam or be refused.
2. Under **API Keys**, create a key with "Sending access" only.
3. In Render, Environment: set `EMAIL_API_KEY` (that key), `EMAIL_FROM` (for example `JK Shah Classes <admissions@yourdomain.com>`; the address must be on the verified domain) and `EMAIL_FOOTER_TEXT` (your business name and postal address, exactly as you want it to read; write `\n` for a new line).
4. Check that `UNSUBSCRIBE_SECRET` (32+ characters) is set in Render: every real email carries a signed unsubscribe link, and the server refuses to send without it. Setting `PUBLIC_API_URL` to your API address lets mail apps such as Gmail offer their own one-click unsubscribe.
5. In Resend, **Webhooks**, add an endpoint: your API address plus `/api/v1/hooks/email`, with the events `email.sent`, `email.delivered`, `email.bounced`, `email.complained` and `email.failed`. Copy its **Signing secret** (starts with `whsec_`) into Render as `EMAIL_WEBHOOK_SECRET`. Leave open and click tracking off.
6. On the **Sending** screen (admin), under Email: add your own addresses and switch Email sending on. Write and approve an email on the Messages screen (its name must match the Timeline step's name) for the Timeline to use.
7. Last, set `EMAIL_MODE=live` in Render. Until then the Sending screen says the server is in mock mode and no test email leaves.
8. Press **Send a test email** next to your address (check the spam folder too). To try the Timeline, make a lead with your own address, with Email sending on and an approved email.
Every real email ends with your footer and an unsubscribe link (in English). A bounce or a spam complaint stops all further email to that lead; WhatsApp and calls carry on. Switch Email sending off at any time to make every email simulated again. Start with a low daily cap: a brand-new sending address builds its reputation slowly.

## Videos on WhatsApp messages (step 7a)
Nothing here is needed for the app to work: a video only ever goes out for real through the WhatsApp gate above (test numbers, Sending on, `WHATSAPP_MODE=live`). Never paste a secret into chat: type it into Render (Environment).
1. Check that `MEDIA_LINK_SECRET` (32+ characters) is set in Render (the Blueprint adds it) and that `PUBLIC_API_URL` is your API address, for example `https://jkshah-crm-api.onrender.com`. WhatsApp fetches the video from a signed address of that API that lasts one hour. Without both, a message with a video is not sent for real: it waits and says why.
2. On the **Videos** screen, a manager or an admin adds an MP4 (H.264 video, AAC sound, 16 MB or less). Someone else approves it (an admin may approve their own). Watch it first with **Watch the video**.
3. On the **Messages** screen, open a WhatsApp message and put the approved video on it (the message goes back to draft; approve it again).
4. At Meta, create the template with a **video header** (choose "Video" as the header type and add a sample video), with the same words as the library message, and get it approved. Then link it on the **Sending** screen as before.
5. A Timeline step whose message carries a video is **skipped, with the reason**, whenever the video is not approved (never the message without its video). A video that was retired after the message was queued is not sent either.
Videos are kept in your database (200 MB in all, 16 MB a file). Only a retired video that no message carries can be removed. Nothing was tested against the real WhatsApp (the sandbox cannot reach Meta).

## Carousels on WhatsApp messages (step 7b part 2)
Only after plain WhatsApp works for you (same Meta keys, Sending on, your own number on the test list) and the owner has applied migration 1000. A carousel goes out for real only through the same gate, to listed numbers.
1. On **Content plan > Carousel**, build and approve a carousel (2 to 10 cards); put it on an approved WhatsApp message on the **Messages** screen and approve the message again. Keep the first test small: 2 cards.
2. Check that `MEDIA_LINK_SECRET` and `PUBLIC_API_URL` are set in Render. WhatsApp fetches every card picture from a signed address of your API that lasts one hour.
3. On the **Sending** screen, open "What to create at Meta" on that message. At Meta (WhatsApp Manager) create a **Marketing** template of type **Carousel** with exactly those words, cards, buttons and picture shape. Card words are fixed, so no variables on the cards; only the words above the cards use {{1}} (first name) and {{2}} (course). Wait until Meta says Approved.
4. Type the template name, choose Approved, **Save link**. If you change the carousel later, the link goes out of date: create the new template at Meta and save the link again.
5. Press **Send a test carousel** to your own number. Check the phone: the words, each card's picture and buttons, and that tapping a button shows up as a reply in the Inbox. Nothing was tested against the real WhatsApp here; tell me what arrives.

## Pictures on WhatsApp messages
Pictures in emails need `MEDIA_LINK_SECRET` and `PUBLIC_API_URL` on the server (the same two settings as WhatsApp pictures) (migration 1300 is already applied live); without the two settings a real email with a picture is not sent. Open the email in your own inbox to check the picture shows (many mail apps hide pictures until you allow them).

Campaigns (part 1) need nothing to be set up: they are simulated only. Migration 1400 (campaigns) is already applied live.

Campaigns (part 2, real sending to your own test contacts) needs migration 1500, applied only when you say "Apply it live". Your first real test, once Meta WhatsApp and Resend work for plain messages and emails:
1. Put your own number (and address) on the test list in Outreach > Sending.
2. For WhatsApp, link the message to its Meta-approved template in Sending. Email needs no link.
3. Switch sending on for that channel, and set `WHATSAPP_MODE` / `EMAIL_MODE` to `live` in Render.
4. Make a small campaign from an uploaded list with your own number or address. The review says how many leads are on your test list.
5. An admin presses Start. Check your phone or inbox; the campaign page shows the "To test contacts" tile.
Nothing here was tested against real Meta or Resend, and every other lead in the campaign stays simulated.

RCS (part 1) needs nothing to be set up: it is simulated only, and migration 1200 is already applied live. Real RCS sending is not built and needs a provider first.

Only after plain WhatsApp works for you and the owner has applied migration 1100. A picture goes out for real only through the same gate, to listed numbers.
1. Add the picture on **Content plan > Carousel** (the picture shelf; JPEG or PNG, 5 MB or less). On the **Messages** screen open a WhatsApp message, choose **Picture**, put it on, then approve the message again (approving the message approves its picture).
2. Check that `MEDIA_LINK_SECRET` and `PUBLIC_API_URL` are set in Render (the same two the videos use).
3. On the **Sending** screen open "What to create at Meta" on that message. At Meta create a template with an **Image** header (add a sample picture) and the same words; wait for Approved; type the name, choose Approved, **Save link**. Changing the picture or the words later makes the link out of date: create the new template and save the link again.
4. Press **Send a test picture** to your own number and check the phone. Nothing was tested against the real WhatsApp here; tell me what arrives.

## Settings the server reads

Listed with their meaning in `.env.example`. `render.yaml` sets the ones above. Optional: `SUPABASE_JWT_SECRET` (only if the project signs tokens with the older shared secret; the first real sign-in shows which kind it is,
and a wrong guess shows as every signed-in call answering 401).

## Rolling back

Render keeps previous deploys: Deploys, then Rollback. To switch the API off entirely, suspend the service; the admin app then shows its "cannot reach the server" state and no data leaves the database.
