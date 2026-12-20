# Status

Last updated: 22 December 2026 (step 4).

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

## Built and tested (step 3: app shell, Leads, Lead profile)
- **Admin app** (`apps/admin`, Next.js): sidebar in the order from the brief, top bar, configurable footer line (business setting, else `FOOTER_TEXT`), sign-in page.
  Built from the **written description only** (indigo and purple, Inter, white cards on a light grey-blue page): the design images were never supplied, so
  spacing, icons and details will differ from them. Sidebar entries for later steps open a plain "not built yet" page.
- **Leads list**: stage tabs with counts, search (name, email, number), filters (temperature, course, source, owner), paging, filters kept in the address,
  table on large screens and cards on phones. **Lead profile**: details, counselling sessions, follow-up cycle (Day 1/3/7/15/21), timeline, AI calls with
  transcript, WhatsApp thread, Take over (with confirmation), Show number (managers and admins; logged).
- **Rules visible on screen**: a number is whole only on the person's own leads; a counsellor sees only their own leads and the unassigned pool; sample rows
  say "Sample", engine-made calls, messages and sessions say "Simulated"; the top bar shows "Sample business" and "Demo speed" when they apply.
- **API added**: `GET /leads`, `GET /leads/:id`, `GET /leads/filters`, `POST /leads/:id/reveal-phone`, `GET /me`; development-only sign-in as a **sample** person
  (`DEV_LOGIN=1`, answers 404 otherwise and always in production). Leads captured into a sample business are marked sample.
- 108 API tests (17 new for reading leads) and 3 admin tests, all passing. Seen working by hand in a real browser: sign-in, tabs, filters, search, Back button,
  Show number (audit row written), Take over, a counsellor's view, phone-sized layout, sign-out. The checks were scripted, so they can be re-run.
- Not done: real sign-in (needs the Supabase project), editing a lead, adding a note, assigning an owner, CSV import screen.

## Built and tested (step 4: Pipeline and AI Calls)
- **Pipeline**: one column per stage (New lead, AI calling, Qualified, Counselling booked, Admitted, Lost, Nurture) with the newest 30 cards each, the true count
  on the column and a "See all" link to Leads. Filters: search, temperature, course, owner. Drag a card to another stage, or use the card's "Move to" menu
  (keyboard and phone). A counsellor can move only their own leads; unassigned and other people's cards cannot be dragged.
- **Moving a lead is a sales decision, so it asks first when it stops automation.** Moving to Counselling booked, Admitted or Lost shows a confirmation, ends the
  open follow-up cycle (`stage_changed`) and queues one "stopped" hand-off so the engine stops calling and messaging. Moves to New lead, AI calling, Qualified
  or Nurture leave automation running. A lead a person already took over gets no second stop. (This is my reading of "a person moved it": easy to change.)
- **AI Calls**: totals (calls, answered, average length, Hot), filters (lead name, status, outcome, temperature, period), one row per call that opens to its
  summary and transcript, "Open lead", paging. Calls from the mock engine say "Simulated"; when all are, a banner says so. Totals are never split by person.
- **API added**: `GET /pipeline`, `POST /leads/:id/stage` (database function `move_lead_stage`), `GET /calls`.
- **Bolify webhook: not built as a separate endpoint.** No Bolify payload shape has been given, so none was invented. Call results already arrive through the
  one signed result webhook (`POST /hooks/engine`) and show up here. A Bolify-specific translator is added once Bolify's details arrive.
- 123 API tests (15 new), 66 shared and 3 admin tests, all passing. Seen working in a real browser: the board, filters, a menu move, a real drag and drop,
  the confirmation (Cancel, Escape, Move) and its effect on the database, a counsellor's limits, AI Calls filters and transcript, phone-sized layouts
  (the browser check found and fixed a sideways scroll on phones). Five rule breaks were tried on purpose and the tests caught each: no ownership check,
  no stop hand-off, cycle left open, a second stop after take-over, call totals ignoring the filters.
- Not verified: the migrations have run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project.

## Not built yet
Bolify-specific webhook (waiting on Bolify's details), WhatsApp and Inbox,
Follow-up cycle, Counselling, Courses, Lead sources screen, Reports, Live demo screen, sign-in screens.

## Waiting on the owner
Design images (screens are built from the written description until they arrive); WhatsApp provider; Bolify API and webhook details; where the existing automation engine lives and its API.
To confirm (my reading, easy to change): "up to 3 retries" means the first call plus 3 retries (4 calls in 48 hours); "a reply moves the lead on" means any
reply other than 1 or 2 moves a New/Nurture lead to Qualified, tells the counsellor and stops the cycle; a lead silent after the cycle goes to Lost.
