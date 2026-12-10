# Business inquiries texted to staff

Some hotels want business calls (partnership, vendor, sponsorship, advertising) to reach one person, not the front desk. The agent never transfers these calls and never agrees to anything; it takes the caller's name, company, best callback number and reason, and records them with `POST /escalations/business-inquiry`. Daisy then:

1. Saves the escalation and posts it to the hotel's chat (Telegram, Teams or Slack) **exactly like the take-message tool** (`POST /escalations`), with the message `BUSINESS INQUIRY: <reason>`, `Company: …` and `Callback: …` lines.
2. If the hotel has it switched on, texts a one-line summary to each staff number in `call_forwarding_configuration.business_inquiry_sms.to`, **from the hotel's own Dextr SMS number** (`hotels.sms_number`, with the hotel's `twilio_configuration`).

Used by: Gather Hospitality (the Director of Operations gets a text for each business call at any of the 5 hotels).

## The text

```
Business inquiry (The 1850 Hotel): Pat Vendor, Blue Ridge Linens, +18285550123, wants to offer a linen service
```

- Parts the caller didn't give are left out. Line breaks and repeated spaces become one space.
- At most 300 characters (two SMS segments). A longer text is cut and ends in `...`.
- The callback number is the one the caller gave (`callback_number`). Without one, it's the number they called or texted from; never a web chat or email id, or a hidden caller ID.
- **Replies go to the hotel's Dextr number**, so to the hotel's text agent when Danny Text is on. Staff should call or text the caller back directly, not reply to the text.
- The text is not added to the caller's conversation history (it goes to staff, not the guest).

## Switch it on for a hotel

Per hotel, inside `hotel_configurations.call_forwarding_configuration` (jsonb; no migration). Set it with the hotel-configuration API:

```http
PUT /api/hotel/<hotel id>/configuration
Authorization: Bearer <admin or superadmin JWT>
Content-Type: application/json

{
  "call_forwarding_configuration": {
    "business_inquiry_sms": {
      "enabled": true,
      "to": ["+18285550199"]
    }
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `enabled` | yes | `true` or `false` (a real boolean). `false` keeps the numbers but texts no one. |
| `to` | when enabled | 1 to 5 staff numbers in E.164 (`+18285550199`), each once. Numbers that are the hotel's own Dextr numbers are skipped when sending. |

`business_inquiry_sms` is stored and updated **on its own**, separately from the forwarding settings in the same object:

- A PUT that sends only `business_inquiry_sms` changes only it; the forwarding rules, default number and `transfer_fallback` stay as they are.
- A PUT that changes the forwarding settings (a new manager schedule, an intern deploy) without `business_inquiry_sms` keeps it.
- `business_inquiry_sms` is replaced whole when sent, so a number can be removed. `"business_inquiry_sms": null` clears just it; `"call_forwarding_configuration": null` clears everything.
- It works with call forwarding off or never set up.

Switch it off with `{"call_forwarding_configuration": {"business_inquiry_sms": {"enabled": false}}}`.

## The route

`POST /escalations/business-inquiry`, behind the same checks as `POST /escalations` (`x-api-key`, caller number in `caller_phone_number` or `X-Phone-Number`, `assistant_phone_number` or `business_id`, `session_type`, and an active session).

| Body field | Required | Meaning |
|---|---|---|
| `reason` | yes | What the caller wants. A missing or blank reason is a `400`, and nothing is saved or texted. |
| `full_name` | no | The caller's name. Missing or blank: `Unknown caller`, as for `POST /escalations`. |
| `company` | no | The caller's company. |
| `callback_number` | no | The best number to call back, as the caller gave it. |

Answers `201` with the saved escalation plus `business_inquiry_sms`:

| `business_inquiry_sms` | Meaning |
|---|---|
| `not_enabled` | The hotel doesn't text business inquiries. |
| `sent` | Twilio accepted the text for every staff number. |
| `partially_sent` | Some numbers got it, some didn't. |
| `not_sent` | No staff number got it: no usable number, no SMS number or Twilio configuration, Twilio refused, or Twilio didn't answer within 3 seconds. |

The text is sent alongside the escalation and **never fails the request**: whatever happens to the text, the escalation is answered as `POST /escalations` would answer it. If the hotel's chat can't be reached, staff are still texted, and the route answers with the same error as `POST /escalations`.

Logs carry ids and counts only, never a phone number or what the caller said. KPIs (one per staff number): `escalation.business_inquiry_sms.sent`, `escalation.business_inquiry_sms.failed`.

## The VAPI tool

Create one tool per environment (prod URL below; DEV: `https://daisy-voice-svc.dev.dextr.ai/escalations/business-inquiry`) and attach it to each hotel's assistant. The `x-api-key` is the same Daisy key the hotel's `takeMessage` tool uses.

```json
{
  "type": "apiRequest",
  "name": "businessInquiry_prod",
  "description": "Business calls only (partnership, vendor, sponsorship, advertising, other business): records the caller's details for the business contact and posts them to the hotel's team. Call it once, after you have the caller's name, company, best callback number and reason. Never for guests, reservations, complaints, emergencies or robocalls.",
  "url": "https://daisy-voice-svc.dextr.ai/escalations/business-inquiry",
  "method": "POST",
  "timeoutSeconds": 20,
  "headers": {
    "type": "object",
    "properties": {
      "x-api-key": { "type": "string", "value": "<Daisy API key>" },
      "Content-Type": { "type": "string", "value": "application/json" }
    }
  },
  "body": {
    "type": "object",
    "required": ["reason", "caller_phone_number"],
    "properties": {
      "full_name": { "type": "string", "description": "The caller's first and last name, as they gave it.", "default": "" },
      "company": { "type": "string", "description": "The company the caller is calling from. Empty if none.", "default": "" },
      "callback_number": { "type": "string", "description": "The best number to call the caller back, digits only with the country code. Empty if they said the number they are calling from.", "default": "" },
      "reason": { "type": "string", "description": "One short sentence: what the caller wants (e.g. offer a linen service for all five hotels).", "default": "" },
      "caller_phone_number": { "type": "string", "description": "The full phone number of the user. This is the number from which the user is calling.", "default": "" }
    }
  },
  "parameters": [
    { "key": "assistant_phone_number", "value": "{{phoneNumber.number}}" },
    { "key": "session_type", "value": "CALL" }
  ]
}
```

## The prompt line

Replace the business-call rule's `takeMessage` call with this tool, so the inquiry isn't posted twice:

> When the caller has given their name, company, best callback number and reason, call `businessInquiry_prod` once with `full_name`, `company`, `callback_number` and `reason`. Do not also call `takeMessage_prod` for it. Then tell the caller their message has been passed to our Director of Operations, who will follow up if there is interest. Never say you sent a text, never give out a staff member's number or email, and never agree to anything.

## Test it on DEV

1. Set `business_inquiry_sms` on a DEV hotel with a test phone you hold as the only number.
2. Create the DEV tool, attach it to the DEV assistant, and call the DEV number as a vendor.
3. Expect the escalation in the hotel's DEV chat and one text from the DEV hotel's SMS number; the tool result shows `business_inquiry_sms: "sent"`.
4. Switch it off (`enabled: false`), call again: the escalation still arrives, no text, `not_enabled`.
