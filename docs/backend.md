# Running the backend locally

Needs Node 22 and a local PostgreSQL 16 with a superuser `crm_test` / `crm_test` (tests and the dev database use it; both scripts refuse a non-local database).

```bash
npm install
npm test                      # rebuilds database crm_test from supabase/migrations, then runs every test
cp .env.example .env          # fill DATABASE_URL, CAPTURE_SECRET and ENGINE_WEBHOOK_SECRET (32+ chars each), SUPABASE_JWT_SECRET (or SUPABASE_URL for newer Supabase keys)
npm run db:reset              # rebuilds crm_dev (DATABASE_URL, default crm_dev)
npm run db:seed               # SAMPLE data: business, people, courses, five sources; prints each source's address and secret once
npm run dev:api               # http://localhost:8787
```

## The screens
In a second terminal (with `DEV_LOGIN=1` set for the API, so the sign-in page can list the sample people):
```bash
npm run dev:admin             # http://127.0.0.1:3000 , passes /api/v1 on to the API at API_URL (default http://127.0.0.1:8787)
```
Pipeline (drag cards between stages), AI Calls, Inbox (WhatsApp conversations, replying after a take-over) and Follow-ups (the Day 1/3/7/15/21 cycle, with the demo speed switch) Counselling (book, move, close and annotate sessions) Courses (courses and their batches) Lead sources (addresses, secrets, CSV import), Reports (totals, funnel, what each person did) Live demo (send a made-up lead and watch the flow), Home (today at a glance, your notifications) and Automations (calling hours, first-call delay, retries, demo speed) are built; the other entries say they are not built yet.
The sign-in page has the real email-and-password form (shown when `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set) and, only while `DEV_LOGIN=1`, a picker of **sample** people from `npm run db:seed`. With neither it says sign-in is not set up yet.

## Real sign-in (Supabase Auth)
People are invited, not self-registered: `npm run add-person -- --email asha@example.com --name "Asha Rao" --role admin --business-name "JK Shah Classes"` (needs `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_URL`; the business name only the first time). The person gets an email, chooses a password at `ADMIN_URL/reset-password` and signs in.
The API checks tokens with `SUPABASE_JWT_SECRET` (shared-secret projects) and/or `SUPABASE_URL` (key-pair projects); see `.env.example`.
The **Team** screen (admins) does the same from the app: add a person, change a role, rename, switch off and on, send a password link. For invitations the API needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `ADMIN_URL`; without the key the screen says to use `add-person`.
To try it without a Supabase project there is a stand-in sign-in service for development and tests only:
```bash
export FAKE_AUTH_DB_URL=$DATABASE_URL SUPABASE_URL=http://127.0.0.1:54321       # for the API and add-person too
npm run fake-auth                          # http://127.0.0.1:54321 (FAKE_AUTH_ALG=ES256 to sign with key pairs; emails land at /__test/outbox)
# admin app: NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_ANON_KEY=fake-anon-key
# add-person:  SUPABASE_SERVICE_ROLE_KEY=fake-service-key ADMIN_URL=http://127.0.0.1:3000
```
It is not Supabase and proves nothing about a real project.

## Post a lead
```bash
curl -X POST http://localhost:8787/api/v1/capture/<SOURCE_ID> \
  -H "Authorization: Bearer <SECRET>" -H "Content-Type: application/json" \
  -d '{"name":"Aarav Shah","phone":"98200 11111","course":"CA","language":"English","message":"Fees?"}'
```
Answers: `202` for a new lead and for a known one (the same answer on purpose), `422` for a bad phone, `401` for a wrong or missing secret,
`429` over the rate limit. Fields: `name`, `phone` (required), `email`, `course` (name, code or alias), `language` (English, Hindi, Marathi), `message`.
Meta Lead Ads, Google Business Profile and WhatsApp click-to-chat do not post in this shape themselves: a small relay (or the existing engine) maps theirs to it.

## The automation (mock engine)
With `ENGINE_MODE=mock` (the default) the API's worker hands each new lead to a simulated engine and the simulated results come back through the signed webhook,
so the whole flow runs on your machine. Nothing is sent to anyone. Set `demo_speed` on the business to run a whole follow-up cycle in about a minute:
```bash
psql "$DATABASE_URL" -c "update public.businesses set demo_speed = true"
```
Or use the switch on the Follow-ups screen (managers and admins only, asks first, audited). Either way it applies to leads handed to the engine from then on: each cycle keeps the speed it started with.
The Live demo screen does this for you: it sends a made-up lead and picks what it will do (`presetScenario(phone, scenario)` in `apps/api/src/engine/mock/engine.ts`). It works only while the engine and WhatsApp are both simulated.
On this machine, turn on demo speed, open **Live demo**, choose a scenario and press Send lead. The API's worker must be running (`WORKER_INTERVAL_MS` above 0, the default is 5000), or nothing moves.
Scenarios: hot_confirms, warm_changes_slot, warm_engages, answers_second_try, never_answers, cool_silent, silent_to_close, replies_midway, wrong_number.
When the real engine is connected, drop the mock with `drop schema mock_engine cascade` and fill in `apps/api/src/engine/live.ts`.

The result webhook expects `x-engine-timestamp` (seconds) and `x-engine-signature: sha256=HMAC_SHA256(ENGINE_WEBHOOK_SECRET, "<timestamp>.<raw body>")`, within 5 minutes.
Without `ENGINE_WEBHOOK_SECRET` it answers 503.

## Production (Supabase)
Apply `supabase/migrations/*.sql` in order (not `shim.sql`). The API connects with `DATABASE_URL` and switches role per request
(`service_role` for capture, `authenticated` with the person's token claims for everything else), the way PostgREST does.
