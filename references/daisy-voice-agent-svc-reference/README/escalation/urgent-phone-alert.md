# Urgent phone alert (backup chain)

For an urgent problem that is not a 911 emergency (a guest locked out, a door code that doesn't work, a guest who can't get in, a safety concern on site), the agent first tries the normal transfer to the manager on duty. If nobody picks up, a chat message alone can wait until morning. With this feature on, the agent calls `POST /daisy/escalation/urgent-phone-alert`, and Daisy keeps phoning and texting the manager on duty, the other area's manager and the hotel's backup contacts until one of them confirms.

Asked for by: Gather Hospitality (Trevor, Dec 8, after a night lockout at The 1850 where the transfer went to voicemail; the chain Nate approved for all five hotels): call the area manager on duty twice, then the other area's on-call manager (Boone <-> Blowing Rock) twice, saying which hotel it's for and that the manager on duty didn't answer, then Heather, then Nate, with a text alongside each call, and keep trying every 10 minutes until someone acknowledges.

It is **off for every hotel** until its configuration turns it on. Life-safety emergencies keep using the [emergency phone alert](emergency-phone-alert.md) (911 first); this is for the urgent cases that are not 911.

## Configuration

Per hotel, inside `hotel_configurations.call_forwarding_configuration`, so the manager is always the person a transfer would ring now:

```http
PUT /api/hotel/<hotel id>/configuration
Authorization: Bearer <admin or superadmin JWT>
Content-Type: application/json

{
  "call_forwarding_configuration": {
    "urgent_alert": {
      "enabled": true,
      "manager_attempts": 2,
      "other_area_hotel_id": "<a hotel of the group in the other area>",
      "backup_contacts": [
        { "name": "Heather Hunter", "phone_number": "+1XXXXXXXXXX" },
        { "name": "Nate Winkler", "phone_number": "+1XXXXXXXXXX" }
      ]
    }
  }
}
```

`call_forwarding_configuration` is merged key by key with the stored one, so this body keeps the transfer rules. `"urgent_alert": null` turns just this off.

| Field | Required | Meaning |
|---|---|---|
| `enabled` | yes | `true` turns it on. Anything else: the route answers `not_enabled` and phones no one. |
| `other_area_hotel_id` | no | A hotel of the same group in another area (a UUID). Its manager on duty, as that hotel's own transfer rules name them at that moment, is called after this hotel's. |
| `backup_contacts` | no | Up to 3 people (`name` at most 100 characters, E.164 `phone_number`, no number twice), called in order after the managers. |
| `manager_attempts` | no | Calls to the manager on duty, and to the other area's manager, in the first round, 1 to 5. Default 2. A transfer the agent already tried counts as one of the manager's. |
| `retry_minutes` | no | Minutes between rounds, 5 to 60. Default 10. |
| `max_minutes` | no | Daisy stops after this many minutes without a confirmation, 10 to 720. Default 120. |

The hotel needs `twilio_configuration` and an SMS number (`resolveOutboundSmsNumber`): the calls and texts come from that number in the hotel's own Twilio account. Otherwise the answer is `no_twilio_setup`.

## What happens

1. The route answers at once. The calls run in the background, so the guest's call is never held up.
2. The alert is saved first (one active alert per session, enforced by a unique index, so a second report of the same call starts nothing). It then follows the session's written handoff: the latest OPEN escalation on this session from the last hour (the agent's `takeMessage`), or, if there is none, Daisy posts one (`URGENT: <summary>`) to the hotel's alerts chat.
3. **Round 1:** the manager on duty (`CallForwardingHelper.resolveForwardingNumber`, as a transfer) up to `manager_attempts` times, minus 1 when `transfer_attempted` is true. Then, with `other_area_hotel_id`, that hotel's manager on duty up to `manager_attempts` times. Then each backup once.
4. **Every `retry_minutes` after that:** each of them once (the text says "STILL NOT CONFIRMED").
5. Each person gets a text (the report, guest name, room and callback number) just before their first call of a round. Each call is a Twilio call with a short spoken message, said twice, and "press 1 if you will take care of it". The manager on duty hears "This is an urgent call from the AI assistant at <hotel>"; everyone after them hears "I'm calling on behalf of <hotel>. The manager on duty didn't answer." Ring time 25 seconds. A call that goes to voicemail leaves the message, but only pressing 1 confirms.
6. One person is called once a round even when they cover two roles (for example the other area's manager is also this hotel's manager that night).
7. After each round Daisy replies to the handoff in the alerts chat with who was called or texted and the outcome (last 4 digits only), and when the next round starts. A round is shortened to end at `max_minutes`.

Before every call Daisy checks again that the alert is still on, unconfirmed and within `max_minutes`, so switching it off or confirming it stops the next call, not just the next round.

It stops when:
- someone presses 1 on a call: the handoff moves to IN_PROGRESS, its chat message is edited to "🟡 In progress: <name> confirmed by phone", and a "✅ <name> pressed 1" reply is posted;
- someone moves the handoff out of OPEN in the chat (a ✅ reaction, a reply, the dashboard);
- the hotel turns `urgent_alert` off;
- `max_minutes` passes: a final "nobody confirmed" reply is posted.

Never called: the hotel's own AI number and the sending number (a forwarded line would ring the agent). One alert per call (session) at a time. A request from the hotel's own AI number is refused (`caller_is_hotel_line`).

## Restarts and deploys

Progress is saved in `urgent_alerts` (one row per alert) after every call, with a 10-minute lease held by one Daisy task (`lease_owner`); only that task can save progress. Between rounds nobody holds it. If the Daisy task stops (a deploy, a crash), the escalation reminders job (`POST /jobs/escalations/reminders`, every ~20 minutes) calls `resumeDue()`, which picks up any active alert that is due and whose lease ran out, from the step it reached. Its answer gains `urgent_alerts_resumed`. Recovery only resumes an alert that is still within `max_minutes`: if the reminders job first sees it after that, the alert ends with the usual "nobody confirmed" note. A crash in the middle of a call can repeat that one call or text. An alert whose task stopped before it linked its handoff finds the conversation's newest handoff first, so a handoff staff already closed still ends it.

## Request and responses

`POST /daisy/escalation/urgent-phone-alert`, the same middleware as the other agent tools (`x-api-key`, caller number, `assistant_phone_number`/`business_id`, `session_type`, an active session).

Body: `{ summary, guest_name?, room?, transfer_attempted? }`. `summary` is required (cut to 300 characters); `guest_name` at most 100 characters, `room` at most 40; `transfer_attempted` defaults to `false`.

Always `200`:
- `{ success: true, started: true, alert_id }`
- `{ success: true, started: false, reason }`, where `reason` is `not_enabled`, `no_twilio_setup`, `caller_is_hotel_line` or `already_running`.

`POST /webhook/urgent-alert/:alertId/ack?token=…` is Twilio's `<Gather>` callback (form-encoded `Digits`, `To`). The token is an HMAC of the alert id (`ENCRYPTION_SECRET`), so nothing is stored for it. A wrong token is `403`; any key but 1 asks again; a 1 on an alert that had already ended unconfirmed hears "This alert has already ended" (request logs redact `token`). It needs `PUBLIC_URL`; without it the calls still ring but can't take the 1, and the texts don't mention it.

KPIs: `escalation.urgent_alert.started`, `.acknowledged`, `.unanswered`.

## VAPI tool

One `apiRequest` tool per environment. Gather prod:

```json
{
  "type": "apiRequest",
  "name": "urgentPhoneAlert_gather_prod",
  "description": "urgentPhoneAlert: keeps calling and texting the managers and the backup contacts until one of them confirms. Only for an urgent problem that is not a 911 emergency (locked out, door code not working, can't get in, a safety concern on site), after the transfer to the manager did not connect or when no transfer is possible. Once per call. The guest stays on this call.",
  "url": "https://daisy-voice-svc.dextr.ai/daisy/escalation/urgent-phone-alert",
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
      "summary": { "type": "string", "description": "What is wrong, in a few plain words, for example: guest locked out of room 308, door code not working. Never a door code or a card number." },
      "guest_name": { "type": "string", "description": "The guest's full name, if given." },
      "room": { "type": "string", "description": "The room or unit, if known." },
      "transfer_attempted": { "type": "boolean", "description": "true if you just tried to transfer this caller to the manager and it did not connect." }
    }
  },
  "parameters": [
    { "key": "assistant_phone_number", "value": "{{phoneNumber.number}}" },
    { "key": "caller_phone_number", "value": "{{customer.number}}" },
    { "key": "session_type", "value": "CALL" }
  ]
}
```

For DEV, the same with `_gather_dev` and `https://daisy-voice-svc.dev.dextr.ai/...` (and the DEV key).

## Prompt rule

> If the guest has an urgent problem that is not a 911 emergency (locked out, the door code doesn't work, can't get into the property, a safety concern on site) and the transfer to the manager did not connect, or a transfer isn't possible right now: take the message as usual, then call urgentPhoneAlert once, with transfer_attempted true if you tried a transfer. If it answers started: true, tell the guest: "I'm calling our managers right now and texting them your details. Someone will call you back at this number as soon as they can." If it answers started: false, just tell the guest their message has gone to the team. Never use it for ordinary requests, and never instead of 911.

## Testing

- Unit tests: `src/services/escalation/__tests__/urgentAlertPlan.test.ts` (rounds, call message, texts) and `urgentAlertService.test.ts` (start checks, two reports at once, closed handoffs, the full chain, one person in two roles, press 1 by each kind of person, channel confirmation, switch-off and time limit between calls, failed texts, lease ownership, resume after a restart).
- On DEV or a sandbox: turn it on for a test hotel with the tester's own phones as manager and backup, call the test AI number, let the transfer ring out, and press 1 on the second call. Never test with a live hotel's real manager numbers.
