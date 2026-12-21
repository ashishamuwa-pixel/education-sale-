# Status

Last updated: 31 December 2026 (step 15).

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

## Built and tested (step 5: WhatsApp and Inbox)
- **Inbox**: conversations (one per lead with messages) with a search by name, tabs All / Unread / Needs a reply / With a person (each with a count), the newest
  message first, an unread number per conversation, and a thread with day headings. It refreshes by itself every few seconds. On a phone it shows the list, then the chat
  with a Back button. The lead profile's WhatsApp tab links to the conversation.
- **A person can write.** The message box opens only after the lead has been **taken over** (a button with a confirmation; it stops automation exactly as before).
  The person who took over, or a manager or admin, can write; a counsellor cannot write in a chat someone else took over. Enter sends, Shift+Enter starts a new line, 1000 characters at most.
- **WhatsApp's 24-hour rule is enforced.** Free text is allowed only within 24 hours of the lead's last message; after that the box closes and says why (approved templates are not set up yet). Outside 9 AM to 8 PM
  the screen warns but still sends. (Both are my reading of your answers.)
- **Safe sending.** A message is saved as Queued, and the background worker sends it through a WhatsApp adapter (`apps/api/src/whatsapp`): Queued, Sent, or Failed with the reason and a
  "Try again" button (the sender, or a manager). A double click saves one message; a failed send waits and retries up to five times, then tells the sender; messages to a lead go out in the order written.
- **Unread is per person**: reading a conversation changes only that person's count. Every send is in the audit log (who wrote to whom, never the text). 20 messages a minute at most per person.
- **API added**: `GET /inbox`, `GET /inbox/:leadId`, `POST /inbox/:leadId/messages`, `POST /inbox/:leadId/read`, `POST /messages/:id/retry`.
- **The real WhatsApp provider is not wired.** `WHATSAPP_MODE=mock` (default) pretends to send and marks the message "Simulated"; the simulated lead then answers through the mock engine, so the demo has a conversation.
  `WHATSAPP_MODE=live` uses a stub that refuses to send until the provider's details are given.
- 143 API tests (20 new), 66 shared and 3 admin tests, all passing. Seen working in a real browser: the list and tabs, opening and reading, taking over (Escape cancels, then confirm), writing,
  Enter and Shift+Enter, one message per send, Queued then Sent, the simulated reply arriving without a reload, a failed message and Try again, the 24-hour closed box, a counsellor's limits,
  the profile link, and the phone layout. Thirteen rule breaks were tried on purpose and each was caught by a test.
- Not built: photos, brochures and file sending, internal notes on a chat, search inside message text, handing a chat back to automation, delivery ticks from a real provider, a sidebar unread badge.
- Not verified: the migrations have run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project.

## Built and tested (step 6: Follow-ups)
- **Follow-ups screen** shows the automatic Day 1, 3, 7, 15 and 21 WhatsApp cycle, one row per lead: name (with Sample and Simulated marks), course, owner, the five day circles (filled once that day's message went out),
  a state, and what happens next or how it ended. Tabs with counts: All / Running / Replied / Counselling booked / No reply / Stopped by a person; search by name; course and period filters (7, 30, 90 days or all time;
  a cycle that is still running always shows); paging; buttons to open the lead or its chat. It refreshes by itself every few seconds. On a phone each row becomes a card.
- **"Stopped by a person"** covers both a take-over and a person moving the lead to Counselling booked, Admitted or Lost (step 4 rule). The lead profile now words that reason too.
- **Next-message times are labelled "expected".** They are worked out from the standard schedule; the engine owns the real clock, so a time here is an estimate, not a promise.
- **Demo speed switch** (on this screen) is for managers and admins only; a counsellor sees "Managers only". Turning it on or off asks first, writes an audit row (only when the value really changes),
  and the top bar's "Demo speed" mark follows without a reload. It applies to leads handed to the engine from now on: each cycle remembers the speed it started with (`follow_up_cycles.demo_speed`), so a cycle already running keeps its pace.
- **Nothing is split by person.** The counts are totals of cycles, never per counsellor, and there is no ranking (the brief's rule).
- **API added**: `GET /follow-ups` (tab, q, courseId, days, page, pageSize), `PUT /settings/demo-speed`. New migration `20261224000100_follow_ups.sql` (cycle speed column and trigger, `set_demo_speed`).
- 156 API tests (13 new), 66 shared and 3 admin tests, all passing. Seen working in a real browser with live mock-engine cycles: running, replied, booked, no-reply and stopped cycles, the counts agreeing with the database,
  tabs, search, course filter, the Chat and Open lead links, the switch (Escape and Cancel change nothing, Turn off changes it, the top bar follows, one audit row, and back on), a counsellor seeing no switch and only their own and unassigned leads, no phone numbers on the screen, and the phone layout. Ten rule breaks were tried on purpose and each was caught by a test.
  A review while testing found one real slip in my own work (the API answered `days` with the list of follow-up days instead of the period asked for); it is fixed and now has a test.
- Not built: a human to-do list of follow-ups (planned with Counselling), editing the cycle's timing, pausing one lead's cycle, an export.
- Not verified: the migrations have run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project. The expected times were checked against the shared schedule code, not against a live engine.

## Built and tested (step 15: Team screen)
- **Team** in the sidebar (admins and managers; counsellors do not see it, and opening `/team` directly gives a plain notice). The list shows each person's name, role, whether they are switched off, and when they were added, alphabetically. No counts, results or anything that compares people; no email addresses (those live only in Supabase and never reach the browser). A box at the bottom explains what each role can do.
- **Admins can:** add a person (name, email, role: an invitation email lets them choose their own password), rename, change a role, switch off and on, and send a new password link. Managers see the list read-only. Nobody is ever deleted.
- **Rules the database holds** (migration `20261231000200_team.sql`; the screen only mirrors them): only an admin changes anything; nobody changes their own role or switches themselves off; the business always keeps an active admin (team changes take turns on the business row, so two admins demoting or switching each other off at the same moment cannot both succeed, tested with two real simultaneous transactions); a person in another business can never be touched; same-value changes do nothing and write no audit line. Every change writes one audit line with a name and role, never an email address. Direct writes to the people table are still closed.
- **Switching off** takes effect at once (the person gets the same "not set up" card as someone who was never added). Their leads stay with them and managers and admins can still see them; nobody new is assigned to them (round-robin skips them). The dialog says how many open leads they hold. Moving leads to someone else belongs to the later "assign an owner" step.
- **Invitations from the screen** need `SUPABASE_SERVICE_ROLE_KEY` (and `SUPABASE_URL`) on the **API server only**. Without it the screen says so and points to `npm run add-person`, and everything else still works. At most 30 invitation emails an hour for the business. If the invitation goes out but the profile cannot be saved, the invitation is withdrawn. "Send password link" looks the address up on the server and never sends it to the browser. The Supabase calls are shared with `add-person` (`apps/api/src/team/supabase.ts`).
- 23 new API tests, 3 new shared tests, 1 new admin test (349 API, 98 admin, 69 shared, all passing). Seen working in Chromium against the stand-in sign-in service (45 checks): the first admin sees only themselves with no role or switch-off buttons on their own row; adding a person by keyboard (typing keeps focus); a duplicate email refused in words; the new counsellor choosing a password, signing in and not seeing Team; a role change showing up for them with no sign-out; a manager seeing the list read-only; rename (Enter saves); the password link email sent from the server; switching off cutting access at once and switching on restoring it; sample people marked Sample, with no password-link button; the open-leads warning; alphabetical order; a 390 px phone with no sideways scrolling; no console errors. The audit lines were read back from the database.
  Thirty-two rule breaks were tried on purpose. Two were first missed and now have tests: the database's own name and role checks when adding a person (the API checks first, so nothing exercised them), and the email being trimmed and lowercased before it is sent (the stand-in lowercases it itself, so the test now records what the API sends). One break attempt of mine did nothing, so I redid it as two real ones (the key appearing in an error message), and the tests now also check the key never shows up when Supabase is down. All are caught.
- **Not verified:** against a real Supabase project (the same stand-in as step 14; real Supabase may word errors differently or limit emails). The invitation and password-link emails and their redirect address (`ADMIN_URL/reset-password`) need the owner's Supabase checklist from step 14.
- **Not built:** changing someone's email address, deleting people, moving a switched-off person's leads (the "assign an owner" step), per-person permissions, signing a switched-off person out of Supabase itself (they lose all access in the CRM at once, and their sign-in expires within the hour), multi-factor sign-in.

## Built and tested (step 14: Real sign-in)
- **Sign in with email and password** through Supabase Auth's own web endpoints (no extra library). A **Stay signed in on this device** box: ticked keeps the sign-in on this device (until you sign out), unticked keeps it in this browser tab only. The access token lasts about an hour and is renewed quietly a minute before it ends; two tabs renewing at once make only one request (a browser lock), because Supabase's refresh tokens work once. If renewal fails the person lands on the sign-in page with "Your sign-in ended" and, after signing in again, returns to the page they were on.
- **Sign out** ends the session on the server too (this device only, waits at most 2.5 seconds), and signs out every other tab of the same browser.
- **Forgot password** and **first-time invite** use the emailed link to a `/reset-password` page: choose a password (10 to 72 characters, typed twice), then sign in normally; the link's own session is ended and its token is removed from the address bar. "Forgot password" gives the same answer for any email, so nobody can find out who has an account. An expired or used link says so and offers a new one. **Change password** (key icon in the top bar) asks for the current password first.
- **No sign-up screen.** People are added with `npm run add-person -- --email ... --name ... --role admin|manager|counsellor` (the first time also `--business-name`, which creates the one real business; nothing else about it is invented). It invites by email with the service key (server only, never printed), then saves the person and two audit lines (no email addresses in them) in one step; if saving fails the invite is withdrawn. A **Team screen** is the next step so admins can do this in the app.
- **A valid account with no profile, or a switched-off person or business,** sees one card, "This account is not set up for the CRM", with no hint about which it is (the same answer for both, so nothing can be probed). The database already returned nothing for them; this is the plain-words front for it.
- **The API checks tokens two ways** (older Supabase projects sign with a shared secret, newer ones with public/private keys): HS256 with `SUPABASE_JWT_SECRET`, or ES256/RS256 with the project's public keys fetched from `SUPABASE_URL`. Only those algorithms are accepted, each with its own kind of key (so a key-pair token can never be "verified" with a shared secret, and the reverse); the token must be for audience `authenticated`, unexpired and have a subject, and when `SUPABASE_URL` is set it must come from that project.
- The development sign-in (`DEV_LOGIN=1`) still works, sits below the real form, is only offered by the API in development, and is closed in production.
- Tests: 29 new API tests (every kind of bad token, both token kinds, the no-profile/switched-off person, the add-person script, the stand-in), 35 new admin tests (session storage, renewal under two tabs, sign out, links, password rules, the lock). Seen working in Chromium (45 checks, once with each token kind, plus a 390 px phone): wrong password, sign-in with the box ticked and not, reload, a new tab and a second browser, sign out here ending the session on the server and in the other tab, quiet renewal (with a short-lived token) and a failed renewal landing on sign-in with the page remembered, the invite link and forgot-password link end to end, an expired link, change password, the no-profile and switched-off person, and no sideways scrolling on a phone. No token or password in the API, sign-in or web logs.
  Thirty-one rule breaks were tried on purpose; eight were first missed. Four are equivalent (the token library refuses the same thing anyway, or one message is shared by both cases); four were real gaps and now have tests (a token with another HMAC size, the cross-tab lock, rollback after a failed save, two real businesses).
- **Not verified: any of this against a real Supabase project.** It was tested against a small stand-in for Supabase's sign-in service (`scripts/fake-supabase-auth.ts`, for tests and development only) written from Supabase's documented behaviour. Real Supabase can differ in small ways (exact error words, rate limits, email timing). When there is a project, run the checklist below.
- **Not built:** a Team screen, multi-factor sign-in, magic links, social sign-in, a "signed in elsewhere" list, sign-out on all devices, alerts for suspicious sign-ins.

### Owner checklist for the real Supabase project
1. Authentication, Providers, Email: **turn off "Allow new users to sign up"** (people are only invited), and set the **minimum password length to 10**.
2. Authentication, URL Configuration: set the **Site URL** to the admin app's address and add `<admin address>/reset-password` under **Redirect URLs** (invite and forgot-password links will not work otherwise).
3. Authentication, Emails: choose a real **email sender** (Supabase's built-in one is rate-limited and meant for testing), and check the Invite and Reset password email texts.
4. Project Settings, JWT Keys: tell me whether the project uses the **legacy shared secret** or **signing keys** (ES256/RS256). Set `SUPABASE_JWT_SECRET` or `SUPABASE_URL` on the API to match.
5. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` for the admin app, `SUPABASE_URL` for the API, and keep `SUPABASE_SERVICE_ROLE_KEY` only where you run `npm run add-person`. Never paste a key in chat; use the secure form.
6. With a throwaway project (allow its host and give keys through the secure form), I can run the whole sign-in checklist for real: invite, choose password, sign in, renew, sign out, forgot password, change password.

## Built and tested (step 13: Automations)
- **Automations screen.** One place to see, and for admins to change, the rules the automation follows. **Calling hours** (start and end, India time, between 9:00 am and 9:00 pm, at least one hour long), **First call** (0 to 30 minutes after the lead arrives) and **If nobody picks up** (1 to 5 retries after the first call, spread over 1 to 168 hours).
  Below them a plain-words summary and a worked example ("a lead arrives at 10:00 am": first call 10:02 am, retries on Day 2 at 9:00 am, Day 2 at 6:02 pm, Day 3 at 10:02 am) that follows every edit and uses the same timing code as the engine. The follow-up days (1, 3, 7, 15, 21), the 3-day silence close, the three languages and "reply 1 or 2" are shown as fixed rules and cannot be edited here.
  Demo speed moved onto this page too (same switch and "are you sure" as on Follow-ups). Managers and admins also see an **Engine** card: simulated or live for the engine and for WhatsApp, hand-overs waiting, hand-overs that failed (counts only, refreshed every 30 seconds).
- **Who can do what.** Only admins change the rules. Managers and counsellors see them read-only, with a notice. Managers and admins change demo speed. Counsellors do not see the Engine card.
- **How a change is made.** One database function, `save_automation_settings`, checks every value again (the screen and API use the same check from `@crm/shared`, and a test keeps all three in step), saves the three groups together, and writes one audit line with only what changed ("Calling hours 09:00-20:00 to 10:00-19:00; Retries 3 to 4"). Saving the same values changes nothing and logs nothing.
  A confirmation lists each change first. **The direct-edit door is closed:** the app's users can no longer write the calling hours, first-call delay, retry columns or demo speed straight into the table (migration `20261231000100_automations.sql`); every change goes through an audited function.
- **Who it reaches.** A lead handed to the engine after a change carries the new rules; a lead already with the engine keeps the ones it started with (seen in a real run, and tested).
- **Retries are "after the first call".** The screen says so: 3 retries means 4 calls in all. This is still an interpretation of the brief's "up to 3 times over 2 days" and is waiting for the owner to confirm.
- 297 API tests (18 new), 62 admin tests (13 new), 66 shared tests, all passing. Seen working in a real browser as admin, manager, counsellor and on a 390 px phone (46 checks): the stored rules shown, the example worked out by hand and matched after an edit, the confirmation listing each change, cancel saving nothing,
  the saved rules and the audit line read back from the database, a reload keeping the rules, a new lead captured afterwards handed over with the new rules while earlier leads kept the old, each bad value refused in words with Save off, defaults restored through the screen, demo speed switched on and off and logged, read-only views for manager and counsellor, the Engine card matching the database (1 waiting, 2 failed), no sideways scrolling and no console errors.
  Forty-one rule breaks were tried on purpose; seven were first missed. Two real gaps now have tests (a change to only the end of the hours, hand-over counts asked for straight through the database by a counsellor). Three are equivalent because the table's own checks already refuse delay 31, 6 retries and 169 hours; the function's checks are a second lock.
- Not built: lead sharing (round-robin, open-lead limit), the footer line editor, changing the fixed follow-up days or languages, per-source or per-course rules, a history screen for rule changes (the audit lines exist), alerts when hand-overs fail beyond the existing notification.
- Not verified: the migration has run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project, so the closed direct-edit door was tested with the app's own database role, not with real Supabase roles. With a real engine, whether it honours the retry and window rules the CRM sends depends on that engine.

## Built and tested (step 12: Home)
- **Home screen** (first screen after sign-in). A greeting by India time with the first name only and today's India date; a note when the numbers include sample or simulated data; five tiles that are plain links (New leads today, Hot leads waiting, Sessions today, Waiting for a reply, Sessions to close);
  **Needs you now** (your own unread notifications, newest first, at most 8, with "Mark all as read"); **Today's sessions** (time order, with the counsellor, kind and state in words: Upcoming, Needs an outcome, Completed, No-show); **Where the leads are** (all seven stages, empty ones too, each a link to Leads filtered by that stage);
  and, for managers and admins only, **Automation today** (AI calls made and answered, WhatsApp messages sent, follow-up cycles running, for the whole business, never split by person). It refreshes itself every 30 seconds and when the tab comes back into view.
- **What each number means.** New today = created on today's India day (first second in, first second of tomorrow out). Hot waiting = Hot and still Qualified (a Hot lead already booked is not waiting). Waiting for a reply = the last message in the conversation came from the lead (the same rule as the Inbox's "Needs reply").
  Sessions today = today's, not cancelled. Sessions to close = scheduled or confirmed and already over. A counsellor sees their own leads plus the unassigned ones; managers and admins see the whole business.
- **Notifications** were already being written (hot lead, reply, booking, slot change, failed hand-off) but nothing showed them. Home shows only your own unread ones. Clicking one opens the lead and marks it read; for a lead you cannot see it has a "Mark read" button instead. Nothing is ever deleted. No sidebar badge, no alerts outside the app.
- **Built as** `home_summary()` (read-only, runs with the caller's rights, stores nothing) and `mark_notifications_read(ids)` (marks only the caller's own), in migration `20261230000100_home.sql`; routes `GET /home` and `POST /notifications/read`. No charts, targets, comparisons with yesterday or per-person numbers.
- 279 API tests (24 new), 49 admin tests (6 new), 66 shared tests, all passing. Seen working in a real browser as manager, counsellor 1, counsellor 2 and on a 390 px phone: every tile compared with an independent SQL count (manager and both counsellors),
  stage bars, session order and states, the automation numbers, notifications (own only, newest first, read ones hidden), opening a notification marks it read, "Mark all as read" touching only the caller's rows and deleting nothing, a notification arriving while the page was open appearing by itself, the counsellor without the automation card, no phone numbers on the page, no sideways scrolling on the phone, no console errors.
  Thirty-six rule breaks were tried on purpose; eight were first missed. Five real gaps now have tests (end edge of today for sessions, a confirmed session that is over, a session that has started but not ended, the 20-session cap, a real lead in the sample note). Three remain on purpose: ordering inside the list (the outer sort repeats it), "only my notifications" (the table's own security rule already guarantees it; the extra filter is a second lock),
  and "today" taken from UTC instead of India (the two dates differ only between 00:00 and 05:30 India time, so a test cannot tell them apart at other hours).
- A phone-number test failed once by chance because a random id held ten digits in a row; it now ignores ids.
- Not built: a notification badge in the sidebar, alerts outside the app, a to-do list for human follow-ups, adding a lead by hand from Home.
- Not verified: the migration has run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project. The "today" edge around India midnight was tested with fixed offsets, not by running the screen across midnight.

## Built and tested (step 11: Live demo)
- **Live demo screen** (first item in the sidebar, shown only while the engine and WhatsApp are both simulated). A manager or admin picks what a made-up lead will do (nine scenarios in plain words, each explained), optionally gives a name, course and language, and presses **Send lead**.
  The screen then follows that one lead every second and a half: the step track (lead arrived, owner assigned, AI call with each try, scored Hot/Warm/Cool, WhatsApp thank-you and brochure, counselling slot offered and the lead's reply, the Day 1/3/7/15/21 cycle and why it stopped, where the lead ends up),
  the call with its transcript, the WhatsApp thread, and what the system recorded. **Send the same lead again** shows the duplicate check. A link opens the full Lead profile. The demo-speed switch is on the page (managers and admins, asks first, audited like on Follow-ups).
  "Finished" appears only when the flow has stopped and nothing has changed for 6 seconds, because the last message can still be on its way. The page keeps its lead across a reload. If nothing moves for 20 seconds it says why (background worker off, outside calling hours, or demo speed off).
- **Safe by construction.** Every request is refused unless both the engine and WhatsApp are the simulated ones (checked by what is actually running, not only the setting), so a demo can never call or message a real person. The phone number is never typed: the database picks a made-up one (+91 90000 00000 to 90000 99999),
  so a real number cannot be used. Only managers and admins can start a demo (checked in the database function too); counsellors see the page with a notice. Starting and repeating are audited and limited to 30 a minute per person.
- **Marked as sample even in a real business.** Demo leads come in through a "Live demo (sample)" website-form source that nobody holds a secret for; a lead is sample data if its business or its source is sample (migration `20261229000100_live_demo.sql`). They look like any lead otherwise, are masked like any lead, and are never deleted (there is no delete button).
- **One fix to the simulated engine found on the way:** at demo speed it waited a full minute between retries instead of the 8 seconds the schedule says, so "Never picks up" took about 4 minutes before the WhatsApp message. It now waits about 8 seconds (a test pins it).
- 255 API tests (23 new), 43 admin tests (21 new), 66 shared tests, all passing. Seen working in a real browser: four scenarios at once in four tabs (hot_confirms, wrong_number, never_answers, warm_changes_slot) run to the end at demo speed, each compared with the database (stage, temperature, number of calls, number of WhatsApp messages, every step state);
  the transcript; the masked phone number; a too-short name refused in words; demo speed switched on through the dialog; send-the-same-lead-again (no second lead, a note on the timeline); a reload keeping the lead; the counsellor's notice with the controls disabled; and the phone layout.
  Twenty-nine rule breaks were tried on purpose; five were first missed. Four (a repeat setting a scenario, an over-long name, a repeat of a lead the demo did not make, the running clock rounding up) now have tests; the fifth (the business check on a repeat) is equivalent, because the source check already implies it.
- Not built: real calls or messages, a scenario editor, sound or recording, links for outside viewers, sending many leads at once, deleting demo leads. The scenarios do not include the lead replying with custom text.
- Not verified: the migration has run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project. The "demo is off" page was not opened in a browser (the API refusal is tested; the page shows the same message the server sends). A new number that happens to be taken at the very same instant by two demos is not covered by a test.

## Built and tested (step 10: Reports)
- **Reports screen** with a period bar (Last 7 days, Last 30 days, Last 90 days, This month, or Pick dates; India days, at most 366) and two filters (course, source). It shows: five headline tiles; the **funnel** of the leads that arrived in the period
  (how many ever reached each step or went past it, as plain bars with the numbers beside them; a lead that was Qualified and later Lost still counts as Qualified; Lost and Nurture are shown as where those same leads are now); leads by source and by course
  (fixed order, a "No course named" row, zero rows kept); AI calls (made, answered, not answered, failed, average answered length, how answered calls ended, temperature, and the median time from arrival to first call with a note that leads arriving outside 9 AM to 8 PM wait on purpose);
  WhatsApp messages (by automation, by a person, replies) and follow-up cycles (how they ended); counselling sessions and demo lectures by status; and **what each person did**.
- **No ranking, by construction.** The people table lists everyone alphabetically (the database orders them, the screen never re-sorts), has no sort controls, no colours, no averages and no comparisons, and its columns are plain counts: messages sent, stage moves, take-overs, sessions booked, sessions completed, no-shows recorded,
  plus open leads as a snapshot of today. A counsellor sees only their own row ("What you did"). The data itself holds no score or rank, and tests check the order, the exact set of fields and the absence of ranking words.
- **Who sees what.** Managers and admins see the whole business. Counsellors see the same sections over the leads they can already see (their own and the unassigned ones). The report runs with the caller's own rights (the database function is `security invoker`), so row-level security decides what is counted.
  No phone numbers appear anywhere in Reports.
- **Sample and simulated data** is counted and labelled: a note above the numbers says how many sample leads, simulated calls and simulated messages are in them (no switch to hide them).
- **Worked out live, nothing stored** (migration `20261228000100_reports.sql`, one read-only function `report_summary`; no new tables). API: `GET /reports?from&to&courseId&source` (last 30 India days when no dates are given).
- **Two things to know when reading it.** The funnel counts what leads *ever reached* (from the stage history), whereas the Lead sources screen counts leads *currently* Qualified or better, so the two can differ. "Admissions made" counts moves to Admitted in the period, whereas the funnel's Admitted
  counts leads that arrived in the period and were admitted, so they can differ too; both are labelled. The people counts for sessions booked, completed and no-shows are read from the wording of the timeline entries that booking and closing write; a test books and closes sessions for real, so a change to that wording breaks the test rather than the numbers silently.
- 232 API tests (19 new), 66 shared and 22 admin tests (7 new, for the period and date rules), all passing. Seen working in a real browser as a manager and as a counsellor: every headline, funnel, source, course, call, message and people number compared with a separately written database count; the periods and date errors (no request sent for a bad range);
  the filters; an empty period; the banner; the alphabetical people table with no sort controls and no ranking words anywhere; the counsellor's own-row view and scope; and the phone layout. A phone-width fault (two side-by-side cards stretching the page) was found by that run and fixed.
  Twenty-four rule breaks were tried on purpose and each is now caught by a test; three were first missed, which showed gaps in my tests (an admission outside the period, an unanswered call in the average length) and one change that turned out to be equivalent (a repeated filter).
- Not built: fees or revenue (none are stored), comparison with the previous period, emailed or scheduled reports, CSV download, charts beyond the funnel bars, any per-person score.
- Not verified: the migration has run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project, so row-level security with real Supabase roles is untested. The mock engine made no calls during the browser run (the clock was outside its call window), so calls and messages in that run were inserted directly; the time to first call was therefore only checked by the API tests.
  Date boxes were checked in Chromium only.

## Built and tested (step 9: Lead sources)
- **Lead sources screen** for managers and admins: a card per source with its kind, Sample and Off marks, default course, leads in the last 30 days, the share that reached Qualified or better, the last lead, and how the last 30 days of arrivals ended
  (new, already known, without a usable phone, refused for a wrong secret; counts only, never the posted details), plus the address to post to with a copy button and a "How to connect" note per kind (the Meta, WhatsApp and Google notes say they have not been tried against real accounts).
  Counsellors see a short "for managers and admins" page and the page never asks the API for sources.
- **Admins** add a source, edit its name and default course, make a new secret, and turn a source off and on. Making a source or a new secret shows the secret **once** (copy button; closing before copying warns first). It is never kept anywhere readable,
  never written to the audit log, never put in browser storage or a link, and gone after the dialog closes or the page reloads. A new secret makes the old one stop working at once. Turning off asks first; nothing is deleted. Turning on needs no question.
- **CSV import** (managers and admins): choose a file, see how many rows were found, which columns were understood and which were left out (common names such as Mobile or Full Name are recognised), the first five rows with phone numbers partly hidden, and a reminder that new leads go
  straight to the automation (simulated while the engine is in mock mode). After importing: new, already known and not imported, with the row numbers of the ones that failed (blank rows are skipped but counted, so the numbers match the file). Empty files, files with no Phone column and files over 1 MB or 2,000 rows are explained and cannot be imported.
  If no CSV source is switched on, a manager is told to ask an admin and an admin is offered to add one.
- **Rules live in the database** (migration `20261227000100_lead_sources_screen.sql`): `lead_source_overview` (replaces `lead_source_stats`), `update_lead_source`, `activate_lead_source`; adding or choosing a default course now requires an active course of the business; turning a source on or off when it is already so does nothing and logs nothing. Every change is audited.
- **Setting added:** `PUBLIC_API_URL` (optional, in `.env.example`): with it the screen shows each source's full address, without it only the path.
- **API added/changed**: `GET /sources` (richer: course, sample mark, address, arrivals), `PUT /sources/:id`, `POST /sources/:id/active` (the old `DELETE /sources/:id` still turns a source off).
- **Nothing is split by person.** Numbers are totals per source; no ranking.
- 213 API tests (13 new), 66 shared and 15 admin tests (9 new, for reading CSV files), all passing. Seen working in a real browser as an admin, a manager and a counsellor: the numbers matching what I posted (3 new, 1 known, 1 without a phone, 1 refused),
  real typing, the secret shown once and then gone, copy to the clipboard, the new secret working and the old one refused, the default course applied to a lead, edit and a blank-name refusal, turn off (leads refused) and on, the manager's and counsellor's views,
  a CSV import with a good, a duplicate, a no-phone and a short-number row (blank row skipped), the bad-file messages, the "no CSV source" messages, and the phone layout. Twenty-two rule breaks were tried on purpose and each is now caught by a test; one was first missed (a manager turning a source on), which showed a gap in my tests.
- Not built: a "send a test lead" button (it would create a real-looking lead), per-source delete, reading Excel files (CSV only), sending leads from Meta/Google directly (they need a forwarding tool or a small server-side script until real accounts are connected).
- Not verified: the migrations have run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project. The Meta, WhatsApp and Google connection notes are not tested against real accounts. The file chooser and clipboard were checked in Chromium only.

## Built and tested (step 8: Courses)
- **Courses screen** lists every course as a card: name, code, Sample and Inactive marks, other names, whether a brochure link is set (it opens in a new tab), and three totals (leads, in progress, admitted).
  Tabs All / Active / Inactive with counts, search by name, code or other name, and a batches list under each course (mode, language, start date, seats; anything not decided shows "Not set"). On a phone the cards stack.
- **Managers and admins** add and edit courses, switch them off and on, and add, edit, switch off and on batches. **Counsellors can only look**; the screen says so, and their totals cover their own and the unassigned leads.
- **Your decisions, as built.** No fee field (nothing is invented; one can be added when real figures are given). Nothing is deleted, only switched off. A name, code or other name that another course already uses is refused with a message
  naming that course (an inactive course still counts, other businesses are separate). A batch start date in the past is allowed. Switching a course off hides it from lists, the lead filters and new-lead matching; leads that already have it keep it,
  and a new lead naming it arrives without a course but keeps the words they wrote.
- **Rules live in the database** (migration `20261226000100_courses.sql`: `save_course`, `set_course_active`, `save_batch`, `set_batch_active`). Direct writes to the two tables are now closed to everyone signed in, so these four functions are the only way in.
  Code 1 to 20 characters, name 1 to 80, up to 10 other names (tidied to lower case, repeats dropped), brochure link must start with https:// and has no spaces. The brochure link is what the thank-you WhatsApp sends, so a change to it is audited on its own line
  (and the screen warns first). Batch names are unique within a course; seats 0 to 100,000. Every change is audited; switching to the state it is already in does nothing and logs nothing.
- **Nothing is split by person.** Counts are totals of leads; there is no ranking.
- **API added**: `GET /courses` (status, q), `POST /courses`, `PUT /courses/:id`, `POST /courses/:id/active`, `POST /courses/:id/batches`, `PUT /batches/:id`, `POST /batches/:id/active`.
- **A fault found on the way, fixed for every dialog:** in the shared dialog box, typing in a form made the cursor jump back to the first box after each key press (tests that fill boxes in one go never saw it; real typing in the browser did).
  This could also have affected the older dialogs (booking, rescheduling, notes); they are fixed too.
- 200 API tests (20 new), 66 shared and 6 admin tests, all passing. Seen working in a real browser as a manager and as a counsellor: counts agreeing with the database for managers and for a counsellor,
  real typing in the dialogs, the refusals (an http:// link, a name clash, a repeated batch name) with their messages, the tidied other names, the brochure warning and its audit line, batches with and without dates (Not set, past date, order),
  switching batches and courses off and on with the question first, the tabs and counts, search, the counsellor's read-only view, and the phone layout. Eighteen rule breaks were tried on purpose and each is now caught by a test;
  one was first missed (a suspended manager could still edit), which showed a gap in my tests and is now covered.
- Not built: fees, deleting, reordering by dragging, per-batch seat counting against admissions, brochure upload (it is a link).
- Not verified: the migrations have run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project. The date box was checked in Chromium only.

## Built and tested (step 7: Counselling)
- **Counselling screen** lists counselling sessions and demo lectures, grouped under day headings in India time (Today, Tomorrow, then "Fri 25 Dec"), with tabs and counts:
  Upcoming / Today / Needs an outcome (the time has passed and nobody has recorded it) / Completed / No show / Cancelled / All. Search by name; filters for kind, course, counsellor
  (managers and admins) and period (open sessions always show). Each row shows the time and length, the lead (with Sample and Simulated marks), the kind and course, the counsellor,
  how it was booked (WhatsApp reply, AI call, or by a person), and the note. Sessions the automation booked show as Simulated. On a phone each row becomes a card.
- **A person can book, move, close and annotate.** "Book a session" (from this screen, with a lead search, or from a lead's profile with the lead already chosen), Reschedule, Completed,
  No-show, Cancel (each of the three asks first), and Add/Edit note (500 characters). The lead profile's Counselling card offers the same.
- **Your decisions, as built.** Booking a *counselling* session moves the lead to Counselling booked and stops automation, exactly like moving the card in the Pipeline; a *demo lecture* changes no stage.
  Completed, No-show and Cancelled never change the lead's stage: a person decides in the Pipeline (the confirm box says so). Booking for a counsellor who already has something at that time
  shows a warning before saving and the confirmation repeats it, but is allowed. Demo lectures are per lead (group lectures come later).
- **Rules live in the database** (migration `20261225000100_counselling.sql`: `book_session`, `reschedule_session`, `set_session_status`, `set_session_note`, `session_clashes`): booking is in the future
  (within a year), 10 to 240 minutes, with an active person of the same business; one open session per lead per kind, so booking again moves it; Completed and No-show only once the session has started;
  all three closings are final; a counsellor acts only on sessions that are theirs or on their own leads (never the unassigned pool's, even though they can see them: the row says "View only");
  only a manager or admin can hand a session to someone else. Every change is audited (who and which lead, never a note's text) and appears on the lead's timeline.
  The person a session is booked for is notified (not when they booked it themselves).
- **Nothing is split by person.** Counts are totals of sessions; there is no ranking.
- **API added**: `GET /counselling` (tab, q, courseId, kind, counsellorId, days, page, pageSize), `GET /counselling/clashes`, `POST /counselling`, `POST /counselling/:id/reschedule`,
  `POST /counselling/:id/status`, `PUT /counselling/:id/note`.
- 180 API tests (24 new), 66 shared and 5 admin tests (2 new, for India-time day names and date boxes), all passing. Seen working in a real browser: the counts agreeing with the database, the
  engine-booked sessions, booking with its two messages for a missing lead or date, the lead moving to Counselling booked, the counsellor being notified, the overlap warning appearing before saving,
  Escape and Cancel changing nothing, reschedule, notes, Completed, No-show and Cancel (the stage staying put each time), the filters, the profile card, a counsellor seeing only their own and unassigned leads'
  sessions ("View only" on someone else's) with the counsellor box fixed to themselves, no phone numbers anywhere, and the phone layout. Eighteen rule breaks were tried on purpose and each is now caught by a test;
  six were first missed, which showed gaps in my tests (a demo lecture on an unassigned lead, someone else's session on an unassigned lead, a lead's own slot counted as a clash, an old open session hidden by the period),
  and one slip in a helper (a date heading with a stray comma) was found by its test and fixed.
- Not built: WhatsApp reminders before a session (they would be real messages), group demo lectures with many attendees, a calendar grid, availability or working-hours rules, syncing with Google Calendar, reopening a closed session.
- Not verified: the migrations have run only on plain Postgres with a small stand-in for Supabase, never on a real Supabase project. The date and time boxes were checked in Chromium only.

## Not built yet
Bolify-specific webhook (waiting on Bolify's details), the real WhatsApp provider,
alerts outside the app, lead-sharing settings, a footer editor.

## Waiting on the owner
Design images (screens are built from the written description until they arrive); a real Supabase project, and which token kind it uses; WhatsApp provider (and its approved templates); Bolify API and webhook details; where the existing automation engine lives and its API.
To confirm (my reading, easy to change): "up to 3 retries" means the first call plus 3 retries (4 calls in 48 hours); "a reply moves the lead on" means any
reply other than 1 or 2 moves a New/Nurture lead to Qualified, tells the counsellor and stops the cycle; a lead silent after the cycle goes to Lost.
