# Running the backend locally

Needs Node 22 and a local PostgreSQL 16 with a superuser `crm_test` / `crm_test` (tests and the dev database use it; both scripts refuse a non-local database).

```bash
npm install
npm test                      # rebuilds database crm_test from supabase/migrations, then runs every test
cp .env.example .env          # fill DATABASE_URL, CAPTURE_SECRET (32+ chars), SUPABASE_JWT_SECRET
npm run db:reset              # rebuilds crm_dev (DATABASE_URL, default crm_dev)
npm run db:seed               # SAMPLE data: business, people, courses, five sources; prints each source's address and secret once
npm run dev:api               # http://localhost:8787
```

## Post a lead
```bash
curl -X POST http://localhost:8787/api/v1/capture/<SOURCE_ID> \
  -H "Authorization: Bearer <SECRET>" -H "Content-Type: application/json" \
  -d '{"name":"Aarav Shah","phone":"98200 11111","course":"CA","language":"English","message":"Fees?"}'
```
Answers: `202` for a new lead and for a known one (the same answer on purpose), `422` for a bad phone, `401` for a wrong or missing secret,
`429` over the rate limit. Fields: `name`, `phone` (required), `email`, `course` (name, code or alias), `language` (English, Hindi, Marathi), `message`.
Meta Lead Ads, Google Business Profile and WhatsApp click-to-chat do not post in this shape themselves: a small relay (or the existing engine) maps theirs to it.

## Production (Supabase)
Apply `supabase/migrations/*.sql` in order (not `shim.sql`). The API connects with `DATABASE_URL` and switches role per request
(`service_role` for capture, `authenticated` with the person's token claims for everything else), the way PostgREST does.
