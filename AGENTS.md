# Rules for AI coding agents

## What this is
An admissions sales CRM for JK Shah Classes (commerce education, India). Leads arrive from five sources, an AI call goes out
through Bolify, WhatsApp follow-ups run (Day 1/3/7/15/21), and counsellors book and run counselling sessions and demo lectures.
It is modelled on the Real Estate CRM (`aistudio-hash/Real-Estate-CRM`): same security model and many of the same rules, with
projects → courses, site visits → counselling sessions, units → batches. We do not copy its visual design.

## Layout
| Path | What |
| --- | --- |
| `apps/api` | Hono API (`/api/v1`). Runs on Node today; the app is `createApp()` so it can be mounted in Next.js later. |
| `packages/shared` | Types, phone rules, stages, capture schema, call-window and follow-up timing, scoring and reply rules, the engine's event contract. Used by the API and (later) the screens. |
| `apps/admin` | The screens (Next.js, Tailwind). Talks only to `/api/v1` through its own address; no database keys in it. `AGENTS.md` inside it is written by Next itself. |
| `apps/api/src/engine` | The adapter: `captureLead` out, one result webhook in. `mock/` is the simulated engine, `live.ts` is a stub until the real engine's details arrive. |
| `supabase/migrations` | One SQL file per change. The database is the security boundary (row level security on every table). |
| `supabase/tests/shim.sql` | Stands in for Supabase's roles and `auth` schema so migrations run on plain Postgres in tests and CI. |
| `scripts` | `db-reset.ts` (rebuild a local database), `seed-sample.ts` (sample data, local only). |
| `docs/STATUS.md` | What is real, simulated and not built yet. Update it in every change that moves something. |

## Never
1. Never send a real message or start a real call from the app, a test or a script. The automation engine is `mock` until the owner
   gives the real engine's details and says go. Real WhatsApp and real email go only through the Sending gates below, to the owner's own test numbers and addresses, and only the owner presses Send or sets `WHATSAPP_MODE=live` or `EMAIL_MODE=live`.
2. Never put a secret, key, token or real customer data in code, tests, logs, docs or chat. Everything secret is an environment variable
   (see `.env.example`). Log lines carry no bodies and no phone numbers.
3. Never invent fees, batch dates, seat counts or lead numbers for the real client. Sample data is flagged `is_sample` and labelled
   "Sample data" on screen.
4. Never score or rank team members. Performance screens show what each person did.
5. Never show a full phone number to anyone but the lead's owner. Managers and admins get an audited "show number".
6. Never weaken, skip or delete a test to make it pass. Never report something as working or checked unless you saw it.
7. Never push to a branch other than the one you were given.

## Rules that hold in code
- Row level security on every table, keyed by `business_id`. The API calls the database as the person (`asCaller`) or, for capture
  only, as `service_role` after checking the source secret (`asService`).
- Capture secrets are stored as `HMAC-SHA256(CAPTURE_SECRET, secret)`; `capture_lead()` is callable by the service role only.
- AI calls go out only between 09:00 and 20:00 India time (business setting; never outside 09:00–21:00). Up to 3 tries over 2 days,
  then WhatsApp anyway.
- The footer line "Powered by AI Studio by Amuwa Corporation" is a business setting (`businesses.footer_text`), default in `FOOTER_TEXT`.
- Any change to an SQL function must keep `apps/api/test/phone-parity.test.ts` green (SQL and TypeScript phone rules agree).

- Automation talks to the engine only through `AutomationEngine` (`captureLead`, `handleResultWebhook`). Results are written by `apply_engine_event` only; the
  engine tables are closed to signed-in roles. Anything the mock produces is flagged `simulated`. Automation never moves a lead a person has taken over.
- The result webhook fails closed: no secret means 503, a bad or stale signature means 401, and a repeated `event_id` changes nothing.

- A lead's WhatsApp reply is read only by `classifyReply` (`packages/shared/src/replies.ts`: word rules, no AI, Stop always wins) and applied only inside `apply_engine_event`. A Stop sets `leads.opted_out_at`
  through `private.stop_contact`: no message is queued, claimed or sent, the Timeline plans nothing, `send_human_message` refuses and the engine is told to stop. People mark or clear it only through
  `set_lead_opt_out` (clearing: managers and admins only, audited by lead name, never by message). Never add a way to message an opted-out lead, and never let a Yes or No move a lead a person booked, admitted or took over.
- An email (Timeline email step) uses only an APPROVED library email. It is written to `lead_emails` as simulated unless the Email gate below clears it (step 6b).
- Real WhatsApp sending (step 6a) passes ONE gate, decided in the database (`private.sending_open` / `claim_messages.allowed`): `WHATSAPP_MODE=live` on the server, the admin's Sending switch on, the lead's number on the admin's test list (`test_recipients`), the daily cap not used up, the lead not opted out.
  Everything else is answered by the mock as simulated. `LiveWhatsApp` refuses any message without `allowed: true`. Only `set_sending_enabled`, `add_test_recipient`, `remove_test_recipient`, `set_sending_cap` and `set_whatsapp_template_link` (admin only, audited, never a number in an audit line) change it. Never widen the gate (no "send to everyone", no list bypass, no number shown in full, no secret in a log).
  A Timeline WhatsApp step is real only with an APPROVED library message linked to a template Meta approved, at the version that was linked; otherwise it is simulated. A real reply comes in through `/api/v1/hooks/whatsapp` (signed by Meta) and goes through the same `ingestEvent` path as every result, so Stop still wins. An agent never presses "Send a test message" or sets `WHATSAPP_MODE=live`: only the owner does.
- Real email sending (step 6b) passes its own ONE gate, decided in the database (`private.email_sending_open` / `claim_emails.allowed`): `EMAIL_MODE=live` on the server, the admin's Email sending switch on (separate from WhatsApp), the lead's address on the admin's test list (`test_recipients`, channel `email`; 10 entries in total with phone numbers), the daily email cap not used up, the lead neither unsubscribed (`email_opted_out_at`) nor opted out (`opted_out_at`), and an APPROVED library email for the step.
  Everything else is answered by the mock as simulated. `LiveEmail` refuses any email without `allowed: true`. Only `set_email_sending_enabled`, `set_email_sending_cap`, `add_test_email` and `remove_test_recipient` (admin only, audited, never an address in an audit line) change it. A real email is built only by `composeLeadEmail`, which refuses without `EMAIL_FOOTER_TEXT` (the owner's words, never invented) and without a signed unsubscribe link, and escapes everything a lead or a writer typed. A bounce or a spam complaint (`/api/v1/hooks/email`, signed by Resend, fail closed) sets `email_opted_out_at`, so no more email goes to that lead; WhatsApp and calls are not affected. Never widen the gate, never show an address in full, never put an address, key or response body in a log or stored error. An agent never presses "Send a test email" or sets `EMAIL_MODE=live`: only the owner does.
  Every real email must carry the signed unsubscribe link (`unsubscribeUrl`, `UNSUBSCRIBE_SECRET`). Unsubscribing sets `leads.email_opted_out_at` through `email_unsubscribe` (service role, public link) or
  `set_lead_email_opt_out` (people; clearing: managers and admins only); it stops email only, never WhatsApp or calls, and never touches `opted_out_at`. The public page must show nothing about the lead and must never change anything on a GET.
- Tara (`apps/api/src/tara/`) is shown totals and first names only (`data.ts`): never add a phone number, email, last name, message, note, transcript or lead owner to what she sees, and never let her rank people.
  She can only SUGGEST: a change is a card in `tara_actions`, done only by `tara_resolve` after the person's Approve, with that person's own rights via the normal functions, once, within 10 minutes. Never give her a way to send, call, approve wording, change settings or delete, and never let typed text count as approval.
- Screens never invent data. Seeded rows say "Sample", anything the mock engine made says "Simulated", and a screen whose step is not built says so plainly.
  A phone number is shown only as the API returns it (whole for the owner, masked otherwise); the screens never fetch or store a raw number elsewhere.
- A person moving a lead to Counselling booked, Admitted or Lost stops automation (open cycle closed, one `stopped` hand-off queued, `STAGES_THAT_STOP_AUTOMATION`),
  and the screen asks first. A counsellor may move only their own leads. Both rules live in `move_lead_stage`, not in the screen.
- A person's WhatsApp message is written only through `send_human_message` (lead taken over by the sender or a manager, inside WhatsApp's 24-hour window, 1 to 1000 characters,
  20 a minute), queued, and sent only by the worker through the `WhatsAppProvider` adapter. `WHATSAPP_MODE=mock` until the owner says go; the live adapter refuses to send.
  The audit log never holds message text. "Read" is per person.
- Call totals on AI Calls are for the filters chosen, never split by person.
- Demo speed (`businesses.demo_speed`) is changed only through `set_demo_speed`: managers and admins only, audited only when the value really changes. It applies to leads handed to the
  engine afterwards; each follow-up cycle keeps the speed it started with (`follow_up_cycles.demo_speed`, set by a trigger). Follow-up counts are totals of cycles, never split by person.
  Times shown for the next message are "expected" (from the standard schedule); the engine owns the real clock.
- Counselling sessions are changed only through `book_session`, `reschedule_session`, `set_session_status` and `set_session_note`. Booking a counselling session moves the lead to Counselling booked and stops
  automation (through `move_lead_stage`); a demo lecture changes no stage; Completed, No-show and Cancelled never change a stage. A counsellor acts only on sessions that are theirs or on their own leads.
  Overlapping sessions warn, never block. Times are shown and typed in India time. Notes never go into the audit log. Session counts are totals, never split by person.
- Courses and batches are changed only through `save_course`, `set_course_active`, `save_batch` and `set_batch_active`; direct table writes are revoked. Only managers and admins may call them. A name, code or other name
  already used by another course (active or not) is refused. A brochure link must be https and a change to it is audited on its own line. No fees are stored. Courses are switched off, never deleted. Course counts are totals, never split by person.
- Lead sources are changed only through `create_lead_source`, `update_lead_source`, `rotate_lead_source_secret`, `activate_lead_source` and `deactivate_lead_source` (admins only; managers and admins import CSVs). A secret is shown once
  when made and never stored readable, logged, audited, put in a link or kept in browser storage. A source's default course must be an active course of the business. The Lead sources screen never shows raw payloads or full phone numbers; arrival numbers are counts only and never split by person.
- Reports come from one read-only function, `report_summary`, which must stay `security invoker` (row-level security decides what is counted) and store nothing. The people table is listed alphabetically by the database, has no sort controls, and holds only plain counts of what was done:
  never add a score, rank, percentage-of-team, average, colour-coding or any other comparison between people; a counsellor sees only their own row. Reports show no phone numbers. Sessions booked, completed and no-shows are read from the timeline titles written by `book_session` and `set_session_status`: change those words only together with the Reports test.
- The Live demo screen was removed on 22 Dec 2026 at the owner's request (routes, screen and `demoAvailable` are gone). Demo speed stays. The database function `demo_prepare` and the "Live demo (sample)" source from migration `20261229000100_live_demo.sql` remain in the database but nothing calls them.
  If a demo is ever added again: allow it only while the engine AND WhatsApp are the simulated ones (check what is actually running), choose the phone number in the database (the +91 90000 block) and never let a person type it, and keep demo leads sample data. Never point a demo at a real number.
- Home comes from one read-only function, `home_summary`, which must stay `security invoker` (row-level security decides what is counted) and store nothing; "today" is the India day. It carries no phone numbers and no per-person numbers, and the automation block is for managers and admins only (null for a counsellor).
  Notifications on Home are the caller's own: they are marked read only through `mark_notifications_read` (or the caller's own `read_at`) and are never deleted.
- The automation rules (calling hours, first-call delay, retries) change only through `save_automation_settings` (admins only, audited with old and new values); demo speed only through `set_demo_speed`. Direct writes to those columns are revoked: never grant them back. The calling-hours limits (9 am to 9 pm) and the other bounds are checked in the database, in `checkAutomationRules` (`@crm/shared`) and on the screen: change all three together, the parity test fails if they drift.
  A change reaches only leads handed to the engine afterwards. The Automations screen shows the follow-up days, silence close and languages as fixed, not editable. The Engine card (hand-over counts) is for managers and admins only.
- Look and feel (redesign): every colour, radius and shadow comes from the tokens in `apps/admin/src/app/globals.css` (both themes, text pairs checked for 4.5:1 contrast; re-check with a contrast calculation if you change one). No hard-coded hex colours, no gradients (`--grad-a` is the one flat accent fill), chart colours from `--chart-*`. Page titles use `.page-title`; small group labels use `.eyebrow`; menus and panels use `Popover`; avatars use `avatarTone`. The top bar's notification bell reads the same `/home` notifications as Home and marks them read through the same call; quick actions open the same dialogs the screens use; the palette's lead results use the same search as the Leads screen (so a counsellor only ever finds their own and unowned leads). Never add a button that does nothing, and never show a number that is not from the real data.
- Dialogs use the shared `Modal`: it must not steal focus when its parent re-renders (it keeps `onClose` in a ref); check new dialogs by typing with the keyboard, not only by filling boxes.
- Team performance screens show what each person did, never a score or ranking of people.
- The development sign-in (`DEV_LOGIN`) must stay closed unless the flag is on, closed in production, and limited to sample people.
- Sign-in tokens and passwords are never logged, put in an audit line, echoed in an error, stored anywhere but the session store (`lib/session.ts`), or left in the address bar. `verifyAccessToken` accepts only HS256 (shared secret) or ES256/RS256 (the project's public keys), each with its own kind of key, and always requires audience `authenticated`, an unexpired token, a subject and, when `SUPABASE_URL` is set, that project as issuer. Never loosen any of these, and never add an "accept any algorithm" path.
- People are added only by an admin (`npm run add-person`, later the Team screen). Public sign-up must stay off; the service role key lives only on the server or the machine running that script, never in `NEXT_PUBLIC_*`, a test, a log or chat. Audit lines for people hold a name and role, never an email address. A person with no profile or a switched-off person or business gets the same answer (`403 NOT_SET_UP`), so nobody can learn which accounts exist.
- The team changes only through `team_add_profile`, `team_rename`, `team_change_role`, `team_set_active` and `team_log_password_link` (admins only, one audit line each with a name and role, never an email address); `team_list` is for managers and admins and returns plain facts only (never counts, results or anything that compares people). Every team change must go through `private.team_admin_guard()`, which takes the business-row lock and looks again, so two admins can never leave the business without an active admin. Nobody changes their own role or switches themselves off. People are switched off, never deleted. The browser never receives an email address: the server looks it up (`emailOf`) only to send a link. `SUPABASE_SERVICE_ROLE_KEY` is read only in `apps/api/src/team/controller.ts` and `scripts/add-person.ts`; keep it out of every other place.
- A lead's owner, name, email, language and course change only through `assign_lead_owner`, `assign_leads` and `update_lead_details`; the direct-write door on `public.leads` is closed for the app's users, so never add a `.update` of those columns from the API or the screens. The phone number is not editable. Managers and admins assign (up to 100 at once); a counsellor can only take an unassigned lead for themselves and edit their own leads. A taken-over chat passes to the new owner (`taken_over_by`, `next_step`) and cannot go to the pool. History and audit lines for an edit say what changed but never hold the email address. `assignable_people` returns only a yes/no `atLimit`, never counts or anything that compares people.
- Notes on a lead are written only through `add_lead_note` (counsellors on their own leads, managers and admins on any); `lead_notes` is read-only for the app's users, notes are never edited or deleted, and the note text must never appear in the history, the audit log, a notification, a log line or anything sent to the engine or a lead. Keep the API tests for the 1,000-character and 200-per-lead limits.
- A lead is added by hand only through `add_lead_by_hand` (source `manual`); the app's users cannot insert into `public.leads`. It must keep the required consent confirmation, the duplicate refusal under the same phone lock as capture (never merge, never reveal whose lead a counsellor cannot see), the 60-an-hour limit, and an audit line with the name only. A hand-added lead starts the normal automatic hand-off, so tests and demos must stay on the simulated engine and never use a real number.
- To-dos for human follow-ups belong to the lead (so to the lead's owner, and they move with the lead) and are written only through `add_lead_todo`, `set_todo_due`, `complete_todo` and `cancel_todo`; `lead_todos` is read-only for the app's users and nothing is ever deleted or edited. The to-do text must never appear in the history, the audit log, a notification, a log line or anything sent to the engine or a lead. To-dos are in-app only (no reminders by WhatsApp, email or push) and must not pause automation, move a stage or notify anyone. No completion rates, scores or per-person comparisons on to-do screens: counts are screen totals only. Keep the API tests for the 20-open limit, the row locks and the counsellor-sees-own-leads-only rule.
- Leads are merged only through `merge_leads` and `unmerge_lead` (managers and admins; nothing is ever deleted). A merged lead has `merged_into` set and is hidden by the `leads_read` policy and the `lead_list` view; people's writes to it or its child rows are refused by the `guard_merged_*` triggers (the service role's plumbing is allowed), and the engine's results for it are ignored. Every new query over `public.leads` inside a security-definer function must skip `merged_into is not null` unless it is deliberately about merged leads. Merging never moves or copies rows, never restarts automation (undo keeps it stopped), and never writes a phone number or email to the history, audit log or a notification. Keep the API tests for the 30-an-hour limit, the lock order, the sample-with-real refusal and the open-count exclusions.
- Refresh tokens are single-use: every renewal goes through the cross-tab lock in `auth.ts`; do not add another place that calls the refresh endpoint.

## Checks before you push
```bash
npm run typecheck
npm test            # needs the local Postgres in docs/backend.md
npm run build -w @crm/admin
```
