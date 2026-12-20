# Status

Last updated: 21 December 2026.

## Built and tested (step 1: schema and capture)
- Database: businesses (with call window, retry rules, demo speed, footer text), people (admin, manager, counsellor), courses,
  batches, leads, history (timeline), audit log, lead sources, raw capture log. Row level security throughout.
- Capture endpoint `POST /api/v1/capture/:sourceId` for Meta Lead Ads, website form, WhatsApp click-to-chat and Google Business Profile
  (as a small JSON; relays map each provider's own format). CSV import through `POST /api/v1/sources/:id/import` (up to 2,000 rows).
- Phone cleaning to E.164 (Indian mobiles and international numbers), duplicate check (same phone and course), round-robin owner with an
  open-lead limit, phone masking unless you own the lead, audited "show number".
- Lead sources API: add (secret shown once), rotate, turn off, list with 30-day numbers.
- 58 automated tests against a real Postgres (capture, assignment, row visibility, masking, secrets, sources, phone-rule parity).

## Built and tested (step 2: automation adapter and mock engine)
- **One door each way.** Leads go to the engine through `captureLead` (a queue in the database, so a lead is never lost if the engine is down; it
  retries after 30 s, 2 min, 10 min, 1 h, 6 h, then tells admins and managers). Results come back through one signed webhook,
  `POST /api/v1/hooks/engine` (contract in `packages/shared/src/engine.ts`). Taking over a lead tells the engine to stop.
- **Mock engine (SIMULATED).** A separate stand-in engine with its own tables that reports only through the webhook. Every call, transcript and WhatsApp
  message it produces is marked simulated, and the wording is placeholder text, not approved WhatsApp templates. It contains no fees or dates.
  Demo speed runs the whole Day 1/3/7/15/21 cycle plus the 3-day silence close in 60 seconds.
- **Live engine: not wired.** `ENGINE_MODE=live` refuses to send anything until the real engine's details are added to `apps/api/src/engine/live.ts`.
- What the results do: store the call (transcript, duration, outcome), score it Hot/Warm/Cool, move the stage, notify the owner of a hot lead,
  book a counselling session on reply 1, ask for another slot on reply 2, stop the cycle when the lead replies, close to Lost after 3 silent days.
- Calls and WhatsApp only between 09:00 and 20:00 India time; a lead arriving at 21:30 is called at 09:00. First call 2 minutes after capture.
- 91 API tests (journeys with a controllable clock, webhook security, take-over rules, retries, row visibility) and 66 shared tests, all passing.
  Seen working by hand: a real server on a local database, leads posted over HTTP, a hot lead booked, a silent lead closed at demo speed.

## Not built yet
Leads and Lead profile screens, Pipeline, AI Calls and Bolify webhook, WhatsApp and Inbox,
Follow-up cycle, Counselling, Courses, Lead sources screen, Reports, Live demo screen, sign-in screens.
**No screen exists yet: the design images (`design/`) are not in the repository.**

## Waiting on the owner
Design images; WhatsApp provider; Bolify API and webhook details; where the existing automation engine lives and its API.
To confirm (my reading, easy to change): "up to 3 retries" means the first call plus 3 retries (4 calls in 48 hours); "a reply moves the lead on" means any
reply other than 1 or 2 moves a New/Nurture lead to Qualified, tells the counsellor and stops the cycle; a lead silent after the cycle goes to Lost.
