# Notes for staff on a Cloudbeds reservation

Two agent tools that put what a caller asks for onto their Cloudbeds reservation **as a reservation note**, so the front desk sees it there:

- `POST /daisy/reservation/note` adds the agent's note ("Danny (AI): Early check-in request: guest asks to arrive around 12 PM").
- `POST /daisy/reservation/guest-contact` hands staff a phone number and/or email address the main guest gave ("Danny (AI): The guest gave this contact number: +13605550142 (not verified; the guest profile was not changed)."). Many OTA bookings arrive with no phone, so staff can't reach the guest.

**Neither route changes anything else on the reservation or the guest's profile.** In particular, a number a caller gives is never written to the guest's phone or cell phone in Cloudbeds. The lockbox and door-code caller-ID lookups and the text codes read those fields, and Daisy can't verify who is calling. A booking id and a guest's name are not proof: OTA confirmation numbers get shared, and the name match accepts close matches. So a caller who knows them must not be able to add their own number and then get a code by caller ID. Staff read the note and decide whether to add the contact themselves.

No migration and no hotel setting: a hotel uses them once its VAPI assistant has the tools. Cloudbeds hotels only; any other PMS answers `not_supported`. Code: `src/cloudbeds/services/guestUpdateService.ts`.

## Shared rules

Both routes sit behind the same middleware as the other agent tools (`x-api-key`, caller number, `assistant_phone_number`/`business_id`, `session_type`, an active session) and take:

| Body field | Required | Meaning |
|---|---|---|
| `booking_id` | yes | The reservation the agent found: the Cloudbeds reservation id, an OTA confirmation number Cloudbeds holds, or Daisy's `BK…` id. Text or a number. |
| `customer_name` | yes | The caller's own first and last name. |
| `agent_name` | no | The name the hotel's agent goes by, which signs the note: `<agent_name> (AI): …`. Set it as a **fixed parameter of the hotel's tool**, never something the model fills in. Letters, spaces, `.`, `'` and `-`, at most 40 characters (anything else is a `400`). Blank or missing: `Danny`. Daisy has no per-hotel agent name of its own yet. |

Before writing, Daisy reads the reservation from Cloudbeds with the hotel's own credentials and property id (another property's reservation is `reservation_not_found`), then refuses unless:

1. the caller's name is a guest's on it, matched as speech-to-text hears it (the same rule as `/daisy/guest-verification/send`; a first name that agrees is required). For the contact route it must be the **main guest** (`not_main_guest` otherwise). This check comes first, so a caller who isn't on the reservation learns nothing about it;
2. the reservation is confirmed or checked in (`reservation_not_active` for cancelled, no-show, not confirmed or checked out).

Every answer the agent can act on is `200 { success: false, reason }`; only a malformed request is a `400`.

The note write must answer within 8 seconds. If Cloudbeds refuses it, the answer is `note_failed` and nothing was saved. If it doesn't answer in time, the answer is `update_uncertain`: the note may or may not have been saved (logged as such), so the agent takes a message instead.

Logs carry ids, field names and reasons only, never a name, number, address or the note. The request log shows both routes' bodies as `[REDACTED]`, and note bodies are kept out of the Cloudbeds HTTP client's request log.

| `reason` | Meaning |
|---|---|
| `not_supported` | The hotel isn't on Cloudbeds. |
| `reservation_not_found` | Cloudbeds has no such reservation for this property. |
| `reservation_lookup_failed` | Cloudbeds or Daisy's booking lookup failed or timed out. |
| `guest_not_on_reservation` | No guest on the reservation has the caller's name. |
| `not_main_guest` | Contact route: the caller is a guest, but not the main guest. |
| `reservation_not_active` | Cancelled, no-show, not confirmed or checked out. |
| `invalid_phone` | Not a full number in the hotel's country (10 digits, or with its country code), or one of the hotel's own numbers. |
| `caller_id_unavailable` | `use_caller_number`, but the session has no caller number that can be used (web chat, hidden or foreign caller ID). |
| `invalid_email` | Not an email address. |
| `note_failed` | Cloudbeds refused the note; nothing was saved. |
| `update_uncertain` | Cloudbeds didn't answer in time; the note may have been saved. Take a message instead. |

## `POST /daisy/reservation/note`

Extra body field `note` (required, up to 2,000 characters). The saved note is the agent's text on one line, any card number replaced by `[number removed]` (a run of 13 to 19 digits that passes the Luhn check, as Cloudbeds itself refuses, or any run longer than 19 digits; phone numbers are shorter, and a 13-digit reservation id usually stays), cut to 500 characters at a word, after `<agent_name> (AI): `. Answers `{ "success": true }`. Uses Cloudbeds `postReservationNote` (KPIs `cloudbeds.api.post_reservation_note[_error]`).

## `POST /daisy/reservation/guest-contact`

| Body field | Required | Meaning |
|---|---|---|
| `phone` | one of these | The number as the caller said it; written in E.164 (`+13605550142`). |
| `use_caller_number` | one of these | `true`: the number the caller is calling or texting from. Not with `phone`. |
| `email` | one of these | The email address. |

Adds one note: `<agent_name> (AI): The guest gave this contact number: +13605550142 and this email address: ada@example.com (not verified; the guest profile was not changed).` It does this whether or not the booking already has a phone or email. Answers `{ "success": true, "saved": ["phone", "email"] }` (the fields in the note).

## The VAPI tools

Same server URL, headers and static parameters as the hotel's other `/daisy/...` tools (DEV: `https://daisy-voice-svc.dev.dextr.ai/daisy/...`), plus `agent_name` as a static parameter.

```json
{
  "type": "apiRequest",
  "name": "addReservationNote_prod",
  "description": "Adds a short note for the front desk to the caller's reservation, for requests the hotel should see on arrival (early check-in, late arrival time, a celebration, an accessibility need). Only after you found the reservation and the caller is a guest on it. Never for card details, complaints or refunds (take a message instead). If the answer is not success, take a message instead.",
  "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation/note",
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
    "required": ["booking_id", "customer_name", "note", "caller_phone_number"],
    "properties": {
      "booking_id": { "type": "string", "description": "The booking id of the reservation you found for the caller.", "default": "" },
      "customer_name": { "type": "string", "description": "The caller's own first and last name.", "default": "" },
      "note": { "type": "string", "description": "One or two plain sentences for the front desk, starting with the kind of request, e.g. 'Early check-in request: guest asks to arrive around 12 PM.' No card numbers.", "default": "" },
      "caller_phone_number": { "type": "string", "description": "The full phone number of the user. This is the number from which the user is calling.", "default": "" }
    }
  },
  "parameters": [
    { "key": "assistant_phone_number", "value": "{{phoneNumber.number}}" },
    { "key": "session_type", "value": "CALL" },
    { "key": "agent_name", "value": "Danny" }
  ]
}
```

```json
{
  "type": "apiRequest",
  "name": "addGuestContact_prod",
  "description": "Passes a phone number and/or email address the main guest gives you to the front desk, as a note on their reservation. It does not change the guest's details on file; the front desk decides. Only for the main guest, after you found the reservation, and after reading the number or email back to the caller and hearing yes. Use use_caller_number when they want the number they are calling from.",
  "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation/guest-contact",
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
    "required": ["booking_id", "customer_name", "caller_phone_number"],
    "properties": {
      "booking_id": { "type": "string", "description": "The booking id of the reservation you found for the caller.", "default": "" },
      "customer_name": { "type": "string", "description": "The caller's own first and last name.", "default": "" },
      "phone": { "type": "string", "description": "The phone number the guest gave, digits only, as they confirmed it. Empty when they gave none or when use_caller_number is true.", "default": "" },
      "use_caller_number": { "type": "boolean", "description": "true when the guest wants the number they are calling from passed on.", "default": false },
      "email": { "type": "string", "description": "The email address the guest gave, as they confirmed it. Empty when they gave none.", "default": "" },
      "caller_phone_number": { "type": "string", "description": "The full phone number of the user. This is the number from which the user is calling.", "default": "" }
    }
  },
  "parameters": [
    { "key": "assistant_phone_number", "value": "{{phoneNumber.number}}" },
    { "key": "session_type", "value": "CALL" },
    { "key": "agent_name", "value": "Danny" }
  ]
}
```

## Prompt lines

> When a guest with a reservation asks for something the front desk should see on arrival (early check-in, late arrival, a special occasion), call `addReservationNote_prod` with a one-line note. On `success: true`, say "I've added that for the front desk"; never promise the request will be granted. On any other answer, take a message instead.

> When the main guest wants to leave a phone number or email so the hotel can reach them (for example, the lookup by the number they're calling from found nothing), read it back, and on their yes call `addGuestContact_prod`. On `success: true`, say "I've added that for the front desk." Never say it was saved to their profile or booking details, and never say it will be used for codes or texts. If `reason` is `not_main_guest`, say only the person the booking is under can leave it. On any other answer, including `update_uncertain`, take a message for the front desk instead.
