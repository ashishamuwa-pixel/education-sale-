# Sales automation backend: how leads reach it and how results come back

This page is for whoever builds or runs the sales automation backend (the "engine"). It is the whole contract: two addresses, one in each direction.
The code is `apps/api/src/engine/live.ts` (sending) and `apps/api/src/engine/results.ts` (receiving); the exact shapes are in `packages/shared/src/engine.ts`.

## 1. The CRM sends every lead to the engine

Every lead that enters the CRM (website or ad form, CSV import, added by hand) is handed to the engine within the first-call delay.
The CRM sends **one HTTPS POST per hand-off** to the address the engine team gives us (`ENGINE_BASE_URL`, the full address of the receiving endpoint).

```
POST <ENGINE_BASE_URL>
Authorization: Bearer <ENGINE_API_KEY>
Idempotency-Key: <a UUID, the same on every retry of the same hand-off>
Content-Type: application/json
```

```json
{
  "idempotencyKey": "5b0a8d6e-0c1f-4a43-9a52-0f2e1c0d7c11",
  "reason": "created",
  "control": "automation",
  "lead": {
    "id": "0e9d2c3a-5a1d-4f58-8f3b-6a1b7f4e9c20",
    "businessId": "1a7b55e3-eb81-4b70-9e8f-b16c04b31120",
    "name": "Aarav Shah",
    "phone": "+919820011111",
    "email": null,
    "language": "hi",
    "courseId": "7c1d0e4e-2f5a-4b66-9c8e-3d2b1a9f0e55",
    "courseName": "CA",
    "brochureUrl": null,
    "source": "Website form",
    "enquiryMessage": "Fees?"
  },
  "policy": {
    "callWindow": { "start": "09:00", "end": "20:00" },
    "firstCallDelayMinutes": 2,
    "retries": { "max": 3, "spanHours": 48 },
    "followUpDays": [1, 3, 7, 15, 21],
    "silenceCloseDays": 3,
    "languages": ["en", "hi", "mr"],
    "demoSpeed": false
  }
}
```

- `reason` is `created` (a new lead), `taken_over` (a person took the lead over) or `stopped` (automation was stopped, for example the lead was moved to Admitted or Lost, or merged).
- `control` is `automation` or `human`. **`human` means: stop calling and messaging this lead now.** Send nothing more to them.
- `lead.phone` is the full number (the engine has to dial it). `courseName`, `brochureUrl`, `email`, `language` and `enquiryMessage` can be `null`.
- `policy` is the rule set to follow. Calls and messages only inside `callWindow` (India time).
- The same `Idempotency-Key` (and `idempotencyKey` in the body) means the same hand-off: please do not create a second lead or start a second cycle.

**Answer** any `2xx` when received. The reply may be JSON with `{"engineRef": "your-id"}` (or `{"id": ...}`); the CRM keeps it. Any other status is treated as a failure and the CRM tries again with growing waits.
The CRM never puts the reply body in its logs.

## 2. The engine sends results back to the CRM

```
POST https://jkshah-crm-api.onrender.com/api/v1/hooks/engine
Content-Type: application/json
x-engine-timestamp: <unix seconds>
x-engine-signature: sha256=<hex>
```

The signature is HMAC-SHA256, with the shared secret `ENGINE_WEBHOOK_SECRET`, over the text `<timestamp>.<raw body>` exactly as sent. A request more than 5 minutes old is refused.
The body is one event, or `{"events": [ ... ]}` with up to 100 events, sent in order. Every event has:

```json
{ "event_id": "unique per event, 1-128 chars", "lead_id": "<lead.id from the hand-off>", "occurred_at": "2026-12-22T11:05:00+05:30", "type": "...", "simulated": false }
```

| `type` | extra fields |
|---|---|
| `call.started` | `attempt` (1-10) |
| `call.completed` | `attempt`, `status`, `outcome` (optional), `duration_sec`, `language` (optional), `transcript` (optional), `summary` (optional), `recording_url` (https, optional), `meeting_notes`, `outcome_analysis` (text, optional), `sentiment` (`hot`, `warm`, `cold` or `negative`, optional), `ai_score` (0 to 100, optional) |
| `message.sent` | `template`, `body`, `message_id`, `offered_slot` (optional ISO time) |
| `message.received` | `text`, `message_id` |
| `cycle.started` | none |
| `cycle.closed` | `reason: "silent"` |

The allowed values for `status`, `outcome` and `template` are in `packages/shared/src/rules.ts` and `packages/shared/src/engine.ts`.
A repeat of the same `event_id` is safe (answered as a duplicate). Unknown event types are ignored, so new ones can be added. A known type with a wrong field is refused with `400` and the reason.
The CRM scores the call (Hot, Warm, Cool) and moves the lead's stage itself; the engine reports what happened, it does not decide the stage.

## 2b. Or: the automation team collects the leads itself (pull mode)

If the engine would rather fetch than receive, set `ENGINE_MODE=pull`. The CRM then keeps every hand-off for the team and sends nothing out. Three calls, all with `Authorization: Bearer <ENGINE_PULL_KEY>`:

```
POST https://jkshah-crm-api.onrender.com/api/v1/engine/handoffs/claim          body (optional): {"limit": 20}   (1 to 50)
POST https://jkshah-crm-api.onrender.com/api/v1/engine/handoffs/<id>/received  body (optional): {"engineRef": "your id"}
POST https://jkshah-crm-api.onrender.com/api/v1/engine/handoffs/<id>/failed    body (optional): {"error": "why"}
```

- `claim` answers `{"success": true, "data": {"handoffs": [ ... ]}}`. Each item is exactly the hand-off shown in section 1, oldest first; its `idempotencyKey` is the `<id>` for the two calls below. A lead's hand-offs come in order: a later one (for example `control: "human"`) is not offered until the earlier one is confirmed.
- Confirm each one with `received` within 5 minutes. A claimed hand-off that is not confirmed is offered again by the next `claim`, with the same id, so a crash on your side loses nothing. Treat the same id as the same lead.
- `failed` means "could not use it": it comes back later after a growing wait, and after five failures the managers are told. Keep the reason short and without phone numbers.
- Results still come back through the signed webhook in section 2.
- Errors: `401` wrong or missing key, `409` the server is not in pull mode, `503` no `ENGINE_PULL_KEY` is set, `422` a bad `limit` or id.
- The key is `ENGINE_PULL_KEY` (32+ characters) in Render, given to the team privately, never in chat.

## 3. Switching it on (the owner does this in Render, never in chat)

On the `jkshah-crm-api` service, Environment:

| Setting | Value |
|---|---|
| `ENGINE_BASE_URL` | the engine's receiving address, from its team (must be `https://`) |
| `ENGINE_API_KEY` | the key the engine team issues (enter it in Render only) |
| `ENGINE_WEBHOOK_SECRET` | already generated by the blueprint: give the same value to the engine team so it can sign |
| `ENGINE_PULL_KEY` | only for pull mode: a long random key (32+ characters) you give the team |
| `ENGINE_MODE` | change from `mock` to `live` (the CRM sends) or `pull` (the team collects) last, when the engine is ready |

While `ENGINE_MODE` is `mock`, nothing leaves the CRM and the simulated engine answers instead. With `live`, the engine places real calls to real people, so switch it on only after a test with a sample lead.
Hand-offs are sent by the CRM's background worker. On Render's free plan the service sleeps when idle, so a lead can wait until it wakes: use the paid plan before real leads arrive.
