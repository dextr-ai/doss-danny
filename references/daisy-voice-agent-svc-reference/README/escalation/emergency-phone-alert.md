# Emergency phone alert

In a life-safety emergency (fire, smoke, a medical emergency, a gas or carbon monoxide smell, a threat or a weapon) the agent never transfers the caller. It tells them to hang up and dial 911, gives the hotel's address, and posts the EMERGENCY handoff (`takeMessage` → `POST /escalations` → the hotel's alerts chat). A chat message doesn't wake anyone at 3 AM, so a hotel can also have the manager on duty **phoned**: in the same reply the agent calls `POST /daisy/escalation/emergency-phone-alert`, and Daisy rings the manager from the hotel's own AI number with a short spoken alert.

Used by: Gather Hospitality (Trevor, Nov 4: "Then, every time, he posts the EMERGENCY alert and also calls the manager on duty's phone, so they know right away even overnight.").

It is **off for every hotel** until its configuration turns it on.

## Configuration

Per hotel, inside `hotel_configurations.call_forwarding_configuration` (the transfer rules), so the alert always rings the same person a transfer would:

```http
PUT /api/hotel/<hotel id>/configuration
Authorization: Bearer <admin or superadmin JWT>
Content-Type: application/json

{
  "call_forwarding_configuration": {
    "emergency_phone_alert": {
      "enabled": true,
      "message": "This is Danny, the AI assistant for {hotel_name}, with an emergency alert. A guest reported: {summary}. They were told to call 911. Again: {summary}. The details are in the hotel's Attention group. Goodbye."
    }
  }
}
```

A `PUT` of `call_forwarding_configuration` is merged key by key with the stored one (as `door_lock_config` is), so the body above keeps the hotel's `enabled`, `default_phone_number` and `rules`. A full transfer-rules body keeps `emergency_phone_alert`. `"emergency_phone_alert": null` turns just the alert off; `"call_forwarding_configuration": null` clears everything.

| Field | Required | Meaning |
|---|---|---|
| `enabled` | yes | `true` turns the alert on. `false`, missing or `null`: the route answers `not_enabled` and phones no one. |
| `message` | no | What the manager hears. `{hotel_name}` is replaced with `hotels.name` and every `{summary}` with the guest's report; it must contain `{summary}`, and should contain it twice (see [Tested on a real call](#tested-on-a-real-call)). At most 600 characters. If it doesn't say "goodbye", " Goodbye." is added, because that word hangs up the call; say it only at the end, since VAPI hangs up on it anywhere. A filled-in message longer than VAPI's 1,000-character voicemail limit is cut with "Goodbye." kept last. Write words the voice reads well: "Attn" is read as "attend". Default: `This is the AI assistant for {hotel_name}, with an emergency alert. A guest reported: {summary}. They were told to call 911. Again: {summary}. The details are in the hotel's alerts group. Goodbye.` |
| `phone_number_id` | no | The VAPI Phone Number id (uuid) of the hotel's AI number. Missing: Daisy lists VAPI's phone numbers (`GET /phone-number?limit=1000`), takes the one whose last 10 digits are `hotels.assistant_phone_number`'s, and caches the id for 6 hours (dropped after a failed call, in case it went stale). |

Call forwarding itself must be on (`call_forwarding_configuration.enabled: true`) with a `default_phone_number`, as it already is for any hotel whose agent transfers to the manager on duty.

## Who is phoned

`CallForwardingHelper.resolveForwardingNumber`, the same function a live transfer uses (`VapiWebhookService.handleTransferDestinationRequest`), on the stored rules in the hotel's timezone: the highest-priority enabled rule that matches now, else `default_phone_number`. For Gather that is the manager on duty for the date, and from midnight to 8 AM the previous date's manager (the overnight rules). There is no legacy env fallback (`HOTEL_MULTIPLE_PHONE_NUMBER_CONFIG`): without a usable E.164 number the answer is `no_manager_number`. A number equal to the hotel's own AI number is refused (`manager_number_is_hotel_line`), since the call would ring the agent itself.

The alert call comes from the hotel's AI number. If the number it rings forwards to the agent (for example a hotel's Google Voice guest line set as a transfer number by mistake), the agent hears the alert as a new emergency call and would phone again, in a loop with no person in it. So no one is phoned when the caller is the hotel's own AI number (`caller_is_hotel_line`), which is what the agent sees when the forwarding keeps the caller ID. A forwarding line that shows its own number instead isn't caught by this.

## The call

`POST https://api.vapi.ai/call` through `VapiOutboundService.createOutboundCall`, from `phone_number_id` to the manager, with a transient assistant (nothing is saved in VAPI):

| Assistant field | Value | Why |
|---|---|---|
| `firstMessage` | the alert | Spoken as soon as the call is answered (`firstMessageMode: assistant-speaks-first`). |
| `firstMessageInterruptionsEnabled` | `false` | A manager's "Hello?" doesn't cut it off. |
| `voicemailDetection` / `voicemailMessage` | `{ provider: "vapi" }` / the alert | If voicemail answers, VAPI waits for the beep, leaves the same words and hangs up. |
| `endCallPhrases` | `["goodbye"]` | The alert ends with "Goodbye", so the call hangs up once it's read out. |
| `hooks` | `customer.speech.timeout` (15 s, once) → `endCall` | Hangs up after 15 s of silence if it's still open. Longer than the 4.6 s voicemail-detection pause seen on the test call, so a pause after a short "Hello?" can't hang up before the alert is read. |
| `model` | `gpt-4o-mini`, temperature 0, the `endCall` tool | Only used if the call is still open after the alert (it normally hangs up on the alert's own "Goodbye"): it repeats the alert once, word for word, then says goodbye. It knows nothing else and can't reach the guest. |
| `maxDurationSeconds` | 90 | Caps a call that somehow stays open. |
| `serverMessages` | `[]` | No webhooks, so Daisy never records the alert as a guest call on the hotel's number (no session, transcript, summary or follow-up SMS). |
| `voice` / `transcriber` | VAPI `Elliot` / Deepgram `nova-3` | The manager hears the same voice as the hotel's agent (Gather). |
| `metadata` | `{ source: "daisy.emergency_phone_alert", hotel_id, session_id }` | Finds the call in VAPI's dashboard. |

The guest's call is never held up or failed by it: VAPI gets 4 s for the phone-number lookup and 6 s to accept the call (it answers in well under a second; the guest is hearing the 911 instruction meanwhile), and every outcome is a `200` the agent can act on. VAPI accepting the call means the manager's phone is ringing; whether they answered is in VAPI's call record (`GET /call/<call_id>`).

### The summary

`summary` is what happened and where, in a few plain words ("smoke and a fire alarm in townhome 3"). Before it's read out, Daisy keeps one plain line, drops `< > { } [ ]`, reads any run of 5 or more digits (a phone number, a 6-digit door code, a ZIP code) as "a number" (hotel names and room numbers such as "The 1850" or "room 204" stay), says "goodbye" as "bye" (VAPI hangs up on that word anywhere in the alert), and cuts it at a word to at most 280 characters. A missing or blank summary still phones the manager, who hears "A guest reported: an emergency."

### One alert per call

A second request on the same session within 10 minutes answers `{ success: true, alerted: true, reason: "already_alerted" }` without phoning again, including while the first is still being placed. A request that failed doesn't count, so the agent can try again. This is kept in memory per Daisy task, so it is best effort across tasks.

## Request and responses

Behind `validatePhoneNumber`, `setSessionData` and `apiKeyMiddleware`, like every `/daisy` agent tool: `x-api-key`, the caller's number (`caller_phone_number` or `X-Phone-Number`), `assistant_phone_number` or `business_id`, `session_type`, and an active session for that caller.

```json
{ "assistant_phone_number": "+18285550100", "caller_phone_number": "+15555550123", "session_type": "CALL", "summary": "smoke and a fire alarm in townhome 3" }
```

| Answer | When |
|---|---|
| `{ "success": true, "alerted": true, "call_id": "…" }` | VAPI accepted the call: the manager's phone is ringing. |
| `{ "success": true, "alerted": true, "reason": "already_alerted" }` | This call already phoned the manager in the last 10 minutes. |
| `{ "success": false, "alerted": false, "reason": "not_enabled" }` | The hotel hasn't turned the alert on. |
| `… "reason": "no_manager_number"` | Call forwarding is off, or no rule and no `default_phone_number` gives a valid E.164 number now. |
| `… "reason": "manager_number_is_hotel_line"` | The resolved number is the hotel's own AI number. |
| `… "reason": "caller_is_hotel_line"` | The caller is the hotel's own AI number: an alert that came back to the agent. |
| `… "reason": "ai_number_not_in_vapi"` | No VAPI phone number matches `hotels.assistant_phone_number` (set `phone_number_id`). |
| `… "reason": "call_failed"` | VAPI couldn't be read, refused the call, failed or didn't answer in time. |

A `summary` that isn't a string is a `400`; anything else the agent sends is ignored. The request body is never logged (`requestLogger` redacts it: the summary can name a guest and their health). Daisy's own log lines carry the hotel and session ids, the VAPI call and phone number ids, the reason and the manager's last 4 digits, never the summary or a full number. (The shared `CallForwardingHelper` logs the number it resolves, as it does for every transfer.)

KPIs (`contextName` `EmergencyPhoneAlertService.alertManager`, `clientId` the hotel's assistant number): `escalation.emergency_phone_alert.placed`, `escalation.emergency_phone_alert.refused` (`not_enabled`, `no_manager_number`, `manager_number_is_hotel_line`, `caller_is_hotel_line`), `escalation.emergency_phone_alert.failed` (`ai_number_not_in_vapi`, `call_failed`).

## VAPI tool

One `apiRequest` tool per environment, attached to each hotel's agent that should use it. The numbers and session type are static parameters, so the agent only writes the summary. Gather prod:

```json
{
  "type": "apiRequest",
  "name": "alertManagerByPhone_gather_prod",
  "description": "alertManagerByPhone: rings the manager on duty's phone with a short recorded emergency alert. Only for life safety (fire, smoke, a medical emergency, gas or carbon monoxide, a threat or a weapon), in the same reply as the 911 instruction and takeMessage_prod, once per call. Never for a lockout or anything else. It is not a transfer: the guest stays on this call.",
  "url": "https://daisy-voice-svc.dextr.ai/daisy/escalation/emergency-phone-alert",
  "method": "POST",
  "timeoutSeconds": 15,
  "messages": [],
  "headers": {
    "type": "object",
    "properties": {
      "x-api-key": { "type": "string", "value": "<the Daisy prod key the other _prod tools send>" },
      "Content-Type": { "type": "string", "value": "application/json" }
    }
  },
  "body": {
    "type": "object",
    "required": ["summary"],
    "properties": {
      "summary": {
        "type": "string",
        "description": "What happened and where, in a few plain words, for example: smoke and a fire alarm in townhome 3. Never a phone number, a door code or a card number."
      }
    }
  },
  "parameters": [
    { "key": "assistant_phone_number", "value": "{{phoneNumber.number}}" },
    { "key": "caller_phone_number", "value": "{{customer.number}}" },
    { "key": "session_type", "value": "CALL" }
  ]
}
```

For DEV, the same with `"name": "alertManagerByPhone_gather_dev"` and `"url": "https://daisy-voice-svc.dev.dextr.ai/daisy/escalation/emergency-phone-alert"` (and the DEV key).

## Prompt rule

Add a step 5 to the agent's life-safety rule, after the `takeMessage` step (Gather's section 2, "Life safety"):

> 5) in that same reply, also call `alertManagerByPhone_gather_prod` once, with `summary` = what happened and where in a few plain words (for example "smoke and a fire alarm in townhome 3"; never a phone number or a code): it rings the manager on duty's phone with a short recorded alert, so they know at once, even overnight. It isn't a transfer: the guest stays with you and still calls 911. Only for life safety, never for a lockout or anything else. If it answers alerted false, don't retry it or mention it: the written handoff already reached the manager.

## Tested on a real call

Nov 4, 2026: local Daisy with a test hotel on the DEV Haven AI number, `default_phone_number` set to the DEV Getaway AI number (an AI answers there), alert on. The route answered `200 { success: true, alerted: true, call_id }` in 1.2 s; VAPI placed the call from the DEV Haven number (`phoneNumberId` found by number), the alert was spoken from 0.9 s, the call hung up by itself after "Goodbye" (`endedReason: assistant-said-end-call-phrase`, 16 s, $0.02), and no session reached Daisy's webhook (`serverMessages: []`).

What it showed: at 7.1 s VAPI's voicemail detection took the answering agent's scripted greeting ("…on a recorded line…") for a voicemail and paused the alert; at 11.8 s it decided otherwise and resumed with the next sentence. The 4.6 s in between were lost: the recording is silent there, and both sides' transcripts skip "smoke alarm in room 2. They were told to call 911." That is why the default message says the report twice. A person answering "Hello?" is much less likely to be taken for a voicemail than an AI greeting, and a real voicemail gets the whole alert after the beep, but neither has been tried on a real phone yet; do that (with the phone owner's OK) before relying on it. Managers on Google Voice should save the hotel's AI number as a contact, so call screening doesn't answer for them.

## Testing

- Unit: `src/services/escalation/__tests__/emergencyPhoneAlertService.test.ts` (setting off, the call payload, day / overnight / default manager, VAPI errors, one alert per call, the summary), `src/controller/__tests__/roomReservationController.emergencyPhoneAlert.test.ts`, `src/controller/__tests__/hotelController.callForwardingConfig.test.ts` (the `PUT` merge), `src/services/vapi/__tests__/vapiOutboundService.test.ts`.
- A real call: set `default_phone_number` (and no rules) to another agent's DEV AI number, so an AI answers, and read the call back with `GET https://api.vapi.ai/call/<call_id>` (`artifact.messages`, `endedReason`). The call's VAPI log (`artifact.presignedLogUrl`) shows `call.voicemailDetected` if detection paused the alert. Never test against a real manager's phone without their OK.
