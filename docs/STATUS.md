# Status

Last updated: 20 December 2026.

## Built and tested (step 1: schema and capture)
- Database: businesses (with call window, retry rules, demo speed, engine mode, footer text), people (admin, manager, counsellor), courses,
  batches, leads, history (timeline), audit log, lead sources, raw capture log. Row level security throughout.
- Capture endpoint `POST /api/v1/capture/:sourceId` for Meta Lead Ads, website form, WhatsApp click-to-chat and Google Business Profile
  (as a small JSON; relays map each provider's own format). CSV import through `POST /api/v1/sources/:id/import` (up to 2,000 rows).
- Phone cleaning to E.164 (Indian mobiles and international numbers), duplicate check (same phone and course), round-robin owner with an
  open-lead limit, phone masking unless you own the lead, audited "show number".
- Lead sources API: add (secret shown once), rotate, turn off, list with 30-day numbers.
- 58 automated tests against a real Postgres (capture, assignment, row visibility, masking, secrets, sources, phone-rule parity).

## Not built yet
Automation adapter and mock (step 2), Leads and Lead profile screens, Pipeline, AI Calls and Bolify webhook, WhatsApp and Inbox,
Follow-up cycle, Counselling, Courses, Lead sources screen, Reports, Live demo screen, sign-in screens.
**No screen exists yet: the design images (`design/`) are not in the repository.**

## Waiting on the owner
Design images; WhatsApp provider; Bolify API and webhook details; where the existing automation engine lives and its API.
