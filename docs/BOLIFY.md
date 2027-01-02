# Bolify AI calling (`ENGINE_MODE=bolify`)

The CRM can place the AI calls itself through Bolify. This is the same engine adapter as `mock`, `live` and `pull` (see `docs/ENGINE.md`), not a second engine:
every new lead still gets its hand-off row from the database trigger, and the worker still hands it over. In this mode the adapter queues a call and the worker sends it.

**Calls only.** This mode places calls and records their results. It does not send WhatsApp messages and does not run the Day 1/3/7/15/21 cycle.
If you switch a deployment from `pull` to `bolify`, the automation team stops receiving hand-offs (the worker takes them), so decide who owns WhatsApp first.

## How an automatic call happens

1. A lead is saved (capture source, file import or Add lead by hand). The database trigger queues the hand-off.
2. The worker gives the hand-off to `BolifyEngine.captureLead`. It checks the lead has a name and a valid phone number, then queues attempt 1 in `call_attempts`
   for the first-call delay (default 2 minutes) later, moved to the start of the calling window if that is outside it. A lead that fails the check gets a
   *Cancelled* row that says why, and no call. Handing the same lead over twice changes nothing (one row per lead and attempt).
3. The worker's next step, `dispatchDue`, asks the database for calls that are due **and allowed** (`claim_call_attempts`): inside the business's calling window (India
   time, from the business settings), the lead not merged, not taken over, not admitted, not lost, and no other call already with Bolify for that lead. Each claimed row is
   marked *Sending* first, so two workers never send the same one.
4. The adapter posts the request to Bolify (below) with a timeout and records the answer (*Submitted* with Bolify's call id if it gave one, or *Failed* with a fixed sentence).
5. Results arrive as engine events (call started, call completed). The existing rules score the call, move the stage and notify the counsellor. A database trigger keeps the
   request row in step: *In progress* (only when the provider says a call started), *Completed*, or *Failed*.
6. A call nobody answered is tried again while the business's retry limit allows (default: the first call plus 3 retries over 48 hours, each inside the window).

Consent is the CRM's existing rule: a lead exists only because it came through a capture source or was added by hand with the "this person asked to be contacted" confirmation.
There is no separate consent flag.

### Statuses (`call_attempts.status`)
`queued` (waiting for its time), `sending` (claimed, request going out), `submitted` (Bolify accepted it), `in_progress` (Bolify said the call started), `completed` (a result arrived),
`failed`, `retry_pending` (a later attempt is waiting), `cancelled` (not made: a person took over, lead admitted or lost, bad phone or name, automation stopped).
Each row also holds the lead, provider, attempt number, request time, Bolify's call id, the HTTP status, the call result, and a short failure reason.
The reason is always one of our own sentences; Bolify's reply text, the key, phone numbers and request bodies are never stored or logged.

### What is retried, and what deliberately is not
| What happened | Result |
|---|---|
| Bolify accepted the request (2xx) | *Submitted* |
| HTTP 429 or 503 ("not processed") | *Failed*, and a *Waiting to retry* attempt after the retry gap |
| HTTP 401 / 403 (key rejected), other 4xx | *Failed*, not retried, managers notified |
| HTTP 5xx other than 503, a timeout, a broken connection | *Failed* with "the call may have been placed: check Bolify", **not retried**, managers notified |
| The server died while sending | Marked *Failed* ("outcome unknown") on the next pass, **never re-sent**, managers notified |

The last three exist so that a lead can never get two calls because of an ambiguous failure.

## The Bolify request
`POST {BOLIFY_BASE_URL}/api/v1/playground/call`, headers `x-api-key: <BOLIFY_API_KEY>` and `content-type: application/json`, body
`{ "first_name", "last_name", "email", "phone_number": ["<number>"], "assistant_id", "dialer_id", "description": "" }`.
First and last name come from the lead (first word, then the rest; the last name may be empty), email from the lead or empty, the number from the lead.
`assistant_id` and `dialer_id` come from `BOLIFY_ASSISTANT_ID` (optional: empty is sent when unset, like the owner's Sheets script) and `BOLIFY_DIALER_ID`. The key never leaves the server.
This is the request as the owner gave it; it has not been checked against Bolify's own documentation or a real run.

## Settings (server environment, see `.env.example`)
`ENGINE_MODE` (keep `mock` until you say go), `BOLIFY_API_KEY`, `BOLIFY_BASE_URL` (https only), `BOLIFY_ASSISTANT_ID`, `BOLIFY_DIALER_ID`, `BOLIFY_WEBHOOK_SECRET`,
`BOLIFY_PHONE_FORMAT` (`e164` or `national`), `BOLIFY_TIMEOUT_MS`. Without the key and the dialer nothing is queued or sent: hand-offs wait and are retried.

## Results and the callback
- `POST /api/v1/hooks/bolify` is built and locked: closed (503) until `BOLIFY_WEBHOOK_SECRET` is set; refuses a missing or wrong secret (401), a body that is not JSON or is over
  256 KB (400). The secret is read from `Authorization: Bearer <secret>` or `x-webhook-secret: <secret>`, compared in constant time.
- **It does not apply anything yet.** Bolify's callback format and signing method were not available, and none was invented, so an accepted callback is answered
  `200 {received: true, applied: false}` and stored nowhere. Until the format is confirmed, results enter the CRM through the signed canonical webhook
  (`POST /api/v1/hooks/engine`, see `docs/ENGINE.md`), for example from a small relay that translates Bolify's callback. Duplicate events there are applied once.
- When Bolify's format is known: translate it to the CRM's call events in `apps/api/src/engine/bolify/callback.ts` and pass each to `ingestEvent`. Scoring, stage moves,
  duplicates and the call-request statuses already work from there.
- Until results arrive, a submitted call stays *Submitted*, and an unanswered call cannot trigger its retry.

## Duplicate test mode (for testing with your own number)
Normally a number that is already a lead is a duplicate: a repeat enquiry adds a note to the existing lead and starts no new call, and "Add lead" refuses it.
An **admin** can switch on **Duplicate test mode** on the Automations screen. For **8 hours** (then it switches itself off) every repeat enquiry, from capture, import or
"Add lead", becomes a **new lead with its own call request**, so one test number can be called again and again.
- It applies to **every number**, not only test numbers: a real customer who enquires twice in that time is called twice. Turn it off when the test is done.
- Turning it on or off is written to the audit trail (on as a warning). A lead made this way says "Test mode: duplicate allowed" in its history.
- A banner shows on Leads and in the Add lead window while it is on. Calling hours, one call in flight per lead, and the checks on name and number are unchanged.
- Use **Merge** afterwards to tidy the test leads.

## The in-call "Webhook Tool" report (`POST /api/v1/hooks/bolify-tool`)
Bolify's assistant has a **Webhook Tool** the AI can use *during* a conversation. It is not a post-call report: it carries only what the AI heard, and it fires only if the
AI decides to use it. It carries **no recording, transcript, duration or call status**, and an unanswered call sends nothing.

- Same secret as the callback address (`BOLIFY_WEBHOOK_SECRET`, `Authorization: Bearer <secret>` or `x-webhook-secret`); 503 while it is not set, 401 when wrong.
- Body (JSON, at most 16 KB): `{ "phone": "...", "outcome": "...", "language": "...", "summary": "..." }`.
  - `phone`: any way of writing the lead's number (same rules as the rest of the CRM); required.
  - `outcome`: `interested_now`, `interested_later`, `callback`, `not_interested`, `wrong_number` or `unclear` (case, spaces and hyphens forgiven); required, anything else is 400.
  - `language`: `en`/`hi`/`mr` or English/Hindi/Marathi; anything else is ignored. `summary`: text, at most 1500 characters.
- It is matched to the lead's latest call request that Bolify **accepted** (status Submitted) and has no result yet. A request still waiting to be sent does not count: 404.
- It is recorded as an **answered** call through the normal result path: outcome, scoring (Hot/Warm/Cool), stage move, Hot notification to the counsellor, and the call
  request becomes *Completed*. The stored summary begins "Reported by the AI during the call", so staff can tell it is not a call log. Duration is 0 (unknown).
- Sent twice for the same call, the second is refused with 404 ("no call is waiting"), because the first already completed the request. Nothing is recorded twice.
- A call the person did not pick up sends nothing, so such a call stays *Submitted* and is **not** retried. Only a real post-call report from Bolify can fix that.

### What to type in Bolify (Assistant, Tools, Webhook for the call)
- **Name:** `report_call_result`
- **Description (for the AI):** "Use this once, at the very end of the call, after the person has said goodbye or the conversation is over. Report how the call went. Never use it before the call is over, and never more than once."
- **Method:** POST. **URL:** `https://jkshah-crm-api.onrender.com/api/v1/hooks/bolify-tool`
- **Headers:** `Authorization` = `Bearer <the BOLIFY_WEBHOOK_SECRET value>` (type the secret only into Bolify's own field, never in chat)
- **Body parameters** (turn them on, add each, mark `phone` and `outcome` as required):
  - `phone`: the phone number of the person you are talking to, with country code.
  - `outcome`: one of interested_now, interested_later, callback, not_interested, wrong_number, unclear.
  - `language`: the language the conversation was held in: English, Hindi or Marathi.
  - `summary`: one or two short sentences on what the person wants (course, timing, questions). No fees or promises.

## The AI Calls screen
A "Call requests to Bolify" panel above the call results: Requests, Queued (including waiting to retry), Submitted (sent, accepted or started), Completed, Failed, and the latest 10
requests with lead, phone (masked unless you own the lead), attempt, status, time and result or reason. `GET /api/v1/calls/attempts`. It shows only real requests, and nothing at all while there are none.

## Test it without calling anyone
- `npm test` runs `apps/api/test/bolify.test.ts`. Every Bolify request goes to a fake `fetch`; the key in the tests is not real. A test proves that
  in `mock` mode a worker pass makes no network request and queues nothing, even if Bolify settings are present.
- Locally: keep `ENGINE_MODE=mock` (the default). The panel stays hidden. To see it with sample rows, insert a few `call_attempts` rows into a local database.

## Going live (only after you authorise it)
1. Confirm with Bolify: the phone format (`BOLIFY_PHONE_FORMAT`), the field that holds the call id in the reply, the callback's format and how it is signed or authenticated.
2. Decide who sends WhatsApp and runs the follow-up cycle, because `bolify` mode takes hand-offs away from the automation team (`pull`).
3. On the API host (Render) set `BOLIFY_API_KEY` (through the host's secret field, never in chat or code), `BOLIFY_ASSISTANT_ID`, `BOLIFY_DIALER_ID`, `BOLIFY_WEBHOOK_SECRET`.
4. Test once with a number you own: set `ENGINE_MODE=bolify`, add one lead by hand with your own number during calling hours, and watch the panel go Queued, Submitted.
   Check the call in Bolify's dashboard. Only then leave it on.
5. To stop: set `ENGINE_MODE` back. Calls still queued stay in the table and are not sent while the mode is not `bolify`; cancel them with
   `select public.cancel_call_attempts(lead_id, 'Switched off')` if you do not want them sent when it is switched on again.

Not confirmed by any real run: the reply's full shape and the callback. (On 31 Dec 2026 Bolify accepted this request from our server for 11 of 12 test leads, HTTP 200, and one answered a "webhook tool" report; the other one got an HTTP 500.)

## If no call goes out (check in this order)
1. **Is the server in the right mode?** Open `https://<your-api>/api/v1/health`: `"engine":"bolify"` must be shown. `"engine":"mock"` means the server places NO real call: a new lead gets a pretend call about 2 minutes later (shown as Simulated, and the AI Calls screen says "AI calling is in simulated mode on the server"). Set `ENGINE_MODE` to `bolify` in Render (Environment) and save; Render restarts the service.
   The blueprint (`render.yaml`) no longer pins `ENGINE_MODE`, `WHATSAPP_MODE` or `EMAIL_MODE`: a fixed value there was put back on every blueprint sync and silently switched real calling off (seen 2 Jan 2027).
2. **Are the settings there?** With `ENGINE_MODE=bolify` the AI Calls screen (admins and managers) says which of `BOLIFY_API_KEY` and `BOLIFY_DIALER_ID` is missing, and the server log has `call.blocked_not_configured` naming them (never their values).
3. **Is the server awake?** On Render's free plan the service sleeps after about 15 minutes without a visit, and the worker only runs while it is awake. A lead arriving wakes it, so the first call still goes out; later retries and next-morning calls do not. Use the Starter plan before real leads.
4. **Read the log.** Every call attempt has one id (`correlationId`, the `call_attempts` id) through these lines, all JSON with `"component":"calls"`: `calls.startup` (mode and worker), `call.scheduled` (lead created, due time, whether the calling window moved it), `call.refused`, `call.duplicate_ignored`, `call.sending`, `call.submitted` (HTTP status, whether Bolify's reply had a call id, and the NAMES of the fields in the reply), `call.failed` (category: `not_configured`, `invalid_lead`, `auth`, `rate_limited`, `provider_unavailable`, `provider_error`, `timeout`, `rejected`), `call.webhook` (Bolify's report or callback received and what happened). No key, phone number, name or reply text is ever logged.
5. **Results:** only an ANSWERED call reports back (Bolify's in-call webhook tool, or Import from Bolify). An unanswered call sends nothing, so its request stays "Submitted" and no retry is planned for it; Bolify's own callback (`/hooks/bolify`) is accepted and logged but not applied because its format has not been given.

## Importing Bolify's call-log export
Until Bolify can send results by itself, a manager or admin opens **AI Calls, Import from Bolify** and chooses the file from Bolify's **Call Logs, Export CSV**.
- Columns used: `phone_number`, `created_at` (UTC), `call_duration_in_sec` (shown as mm:ss), `call_sentiment`, `status`, `call_transcribe`, `meeting_notes`, `outcome`. Names and cost are ignored.
- A row is matched to the CRM's call request for the same number that was sent up to 60 minutes before the call began. No match, no import (Playground tests and calls from other tools are skipped).
- Completed becomes an answered call and Failed a failed one. The export cannot say "not answered", and the CRM would retry such a call, so the importer never uses it.
- Sentiment decides the outcome: HOT interested now, WARM interested later, NEGATIVE not interested, COLD or blank unclear. A call the AI reported itself during the call keeps that outcome.
- Importing the same file again changes nothing. Nothing is sent to Bolify and no call is placed.

