# A caller's recent messages

A guest who already left a message (a refund question, say) often calls back, and the agent takes the same message again or transfers again. With `POST /escalations/recent` the agent can check whether this caller already left one and say "I see you left a message earlier; it's with the team" instead.

**The agent never reads a summary back or shares any detail from it** (what it was about, names, amounts, dates). Matching is by caller ID only, which can be shared (a household or office line) or spoofed, so the person calling may not be the one who left the message. The summaries are only for the agent to tell whether the caller is following up on the same thing.

Read-only, no migration, no hotel setting: a hotel uses it once its VAPI assistant has the tool below.

## The route

`POST /escalations/recent`, behind the same checks as `POST /escalations` (`x-api-key`, caller number in `caller_phone_number` or `X-Phone-Number`, `assistant_phone_number` or `business_id`, `session_type`, and an active session). No other body fields.

It reads the `escalations` rows (what `POST /escalations` and `POST /escalations/business-inquiry` saved) that:

- are for the hotel the session is for,
- were left from the same phone number (stored numbers compared as digits only),
- were left in the last 7 days, and
- weren't left on this session (a message from earlier in the same call isn't news).

At most 3, newest first. Only a call's caller ID or an SMS sender is looked up; a web chat or email session, or a hidden caller ID's short stand-in, answers `caller_id_unavailable` and reads nothing.

```json
{
  "has_recent_messages": true,
  "messages": [
    {
      "created_at_local": "Nov 9, 3:12 PM",
      "days_ago": 1,
      "summary": "Guest Jane Doe asks for a refund of the deposit for booking 6098484913491…",
      "status": "OPEN"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `created_at_local` | When it was left, in the hotel's timezone. |
| `days_ago` | Calendar days before today in the hotel's timezone: `0` today, `1` yesterday. |
| `summary` | The saved message on one line, at most 200 characters (cut at a word, ending in `…`). For the agent only: never read back or shared with the caller. |
| `status` | **Informational only.** `OPEN` or `DONE`: staff mark a message `DONE` on the dashboard or, at hotels with `escalation_report_configuration.allowed_emojis`, by reacting to it in the hotel's chat. Many hotels never do (The Marlo: none of its 40 messages in the last 30 days), so `OPEN` does not mean nobody has seen it. `IN_PROGRESS` exists in the enum but nothing sets it. The agent must never tell a guest whether their message is open, done or handled; only that the earlier message is with the team. |

Nothing found: `{ "has_recent_messages": false }`. No usable caller number: `{ "has_recent_messages": false, "reason": "caller_id_unavailable" }`. Both are `200`.

Logs carry the hotel id, session id and count only.

## The VAPI tool

Same server URL, headers and static parameters as the hotel's `takeMessage` tool; only the path differs (DEV: `https://daisy-voice-svc.dev.dextr.ai/escalations/recent`).

```json
{
  "type": "apiRequest",
  "name": "checkRecentMessages_prod",
  "description": "Checks whether this caller already left a message for the hotel team in the last 7 days. Call it once, before taking a new message or transferring a caller who wants to follow up on something. Returns up to 3 earlier messages with when they were left and a short summary, for you only: never read a summary back or share any detail from it (caller ID can be shared or spoofed), and never say whether a message is open, done or handled. Only say that their earlier message is with the team.",
  "url": "https://daisy-voice-svc.dextr.ai/escalations/recent",
  "method": "POST",
  "timeoutSeconds": 10,
  "headers": {
    "type": "object",
    "properties": {
      "x-api-key": { "type": "string", "value": "<Daisy API key>" },
      "Content-Type": { "type": "string", "value": "application/json" }
    }
  },
  "body": {
    "type": "object",
    "required": ["caller_phone_number"],
    "properties": {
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

> When a caller wants to follow up on something they called about before (a refund, a complaint, a request), first ask what it is about, then call `checkRecentMessages_prod`. If an earlier message is about the same thing, say only that their earlier message is with the team, and ask if there is anything new to add; take a new message only if there is. Never read a summary back, word for word or in your own words, and never share anything from it (what it was about, names, amounts, dates): caller ID can be shared or spoofed, so the caller may not be the person who left it. Never say whether a message is open, done or handled, whatever `status` says.
