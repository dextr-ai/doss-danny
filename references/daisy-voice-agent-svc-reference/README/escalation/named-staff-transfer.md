# Live transfer to a named staff member

Some callers ask for one person by name, for example an Expedia or Cloudbeds support agent returning a case to "Heather". With `call_forwarding_configuration.named_contacts` and a `transferToNamedStaff` Function tool on the agent, Daisy puts the call through to that person. The transfer itself is the one the manager transfer uses: the same live call control `transfer` command, the same warm transfer and, with `transfer_fallback` on, an unanswered or declined call comes back to the agent, which says the fallback message and carries on.

Used by: Gather Hospitality (support callers asking for Heather or Justin at any of the 5 hotels).

## Why a Function tool, not a Transfer Call tool

Two things learned on Nov 25 rule out a second Transfer Call tool:

- **Vapi can't load an assistant that has two `transferCall` tools** (`POST /chat` answers 400 "Assistant not found"; real calls fail with `call.start.error-get-assistant`). Every Gather agent already has one, the dynamic manager transfer (`new_transferEscalationToManager`).
- **A `transferCall` tool with no destinations, called with a custom argument, dials the argument's value.** Called with `{"staff_name": "heather"}`, Vapi dialled "heather" as the number and never asked Daisy (call `01a2129a`, ended `assistant-forwarded-call`).

So this follows Vapi's documented pattern for custom transfers ([dynamic call transfers](https://docs.vapi.ai/calls/call-dynamic-transfers)): a plain Function tool whose server transfers the call through the call's control URL, then answers the tool call.

## How it works

1. The agent calls the Function tool `transferToNamedStaff_<suffix>` with `{"staff_name": "heather"}`. Vapi sends its `tool-calls` server message to the tool's `server.url`, `POST /webhook/vapi/event`, with the tool's `x-vapi-secret` header. The message carries the live `call` (with `monitor.controlUrl`), the call's Vapi `phoneNumber` and `toolCallList` ([server events](https://docs.vapi.ai/server-url/events); the Function tool's `server` in Vapi's API reference: "Webhook contains the call, assistant, and phone number objects").
2. Daisy (`VapiWebhookService.handleToolCalls`) serves only tool calls whose name is `transferToNamedStaff` or starts with `transferToNamedStaff_`. A `tool-calls` message with none of those gets the usual `{ received: true }`, as before.
3. It finds the hotel by the call's assistant phone number (as the manager transfer does) and the one enabled contact whose `key` or `name` is `staff_name`, case and spacing ignored.
4. It posts `{ type: "transfer", destination, content: "Transferring your call now." }` to `${controlUrl}/control`, exactly as the manager transfer does, with the contact's number, the hotel's transfer mode and `transfer_fallback` (the contact's `fallback_message` first).
5. It answers the tool call: `{ "results": [{ "name": "<tool name>", "toolCallId": "<id>", "result": "Transferring the caller to Heather Hunter now." }] }`.

In every other case nobody is transferred, and the result tells the agent to take a message: `The call was not transferred: couldn't connect to Heather Hunter. Don't try to transfer again. Take a message for a callback instead.` That covers an unknown or ambiguous name, a switched-off contact, a hotel without `named_contacts`, no control URL or assistant phone number on the call, no hotel for the number, a configuration it can't read, and Vapi refusing the transfer (a 4xx answer) or not being reachable at all. The handler never throws. A caller's words can only ever reach a configured number, and the name repeated in the result is cut to 40 letters and spaces. If the agent asks for two transfers in one turn, only the first is made.

The manager transfer (`transfer-destination-request`) is unchanged and never reads a name.

One case is neither: the control request gets no clear answer (it times out after 10 seconds, the connection drops, or Vapi answers 5xx). Vapi may have accepted the command and be transferring the call, so Daisy does not say it failed. The result is `The transfer to Heather Hunter was requested, but it isn't confirmed. Say only "One moment, please." If the caller is still with you after that and speaks again, the transfer didn't go through: tell them you couldn't connect them, and take a message for a callback. Don't try to transfer again.`

A success here means Vapi accepted the transfer, not that the person answered. If nobody picks up, Vapi brings the call back to the agent with the fallback message (see `transfer_fallback` below).

KPIs: `call.transferred` and `call.transferred.named_contact` (contextId = the contact's key) when Vapi accepts the transfer; `call.named_contact_transfer.refused` (no such contact, hotel or control URL; the reason is in the log); `call.named_contact_transfer.failed` (Vapi refused the transfer with a 4xx, could not be reached, or an unexpected error before the request); `call.named_contact_transfer.unconfirmed` (no clear answer, see above).

## Set it up for a hotel

Per hotel, inside `hotel_configurations.call_forwarding_configuration` (jsonb; no migration):

```http
PUT /api/hotel/<hotel id>/configuration
Authorization: Bearer <admin or superadmin JWT>
Content-Type: application/json

{
  "call_forwarding_configuration": {
    "named_contacts": [
      { "key": "heather", "name": "Heather Hunter", "phone_number": "+18285550101", "enabled": true },
      { "key": "justin", "name": "Justin", "phone_number": "+18285550102", "enabled": true,
        "fallback_message": "Justin couldn't pick up just now. I can take a message so he can call you back." }
    ]
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `key` | yes | What the agent passes as `staff_name`. 1 to 40 lowercase letters, digits, `_` or `-` (lowercased on save). |
| `name` | yes | The person's name, also matched whole (at most 100 characters). Said back in the tool result. |
| `phone_number` | yes | E.164. |
| `enabled` | yes | `true` or `false` (a real boolean). `false` keeps the entry, but the tool then connects nobody and the agent takes a message. |
| `fallback_message` | no | Said after an unanswered transfer to this person when `transfer_fallback` is on (at most 1,000 characters). Missing or blank: `transfer_fallback.message`, else Daisy's default (which says "the manager"). |

- At most 10 people. No key or name may belong to two people (including one person's key as another's name): a 400.
- `named_contacts` is merged like the other keys of `call_forwarding_configuration`: a PUT with only `named_contacts` keeps the rules, default number and `transfer_fallback`, and a PUT without it keeps it. It is replaced whole when sent; `"named_contacts": null` clears it.
- It works whether the manager's number comes from the rules or from the legacy env config.
- The transfer mode is the hotel's: with `transfer_fallback` off, it is the plain `warm-transfer-say-message` transfer, and an unanswered call is not brought back.
- The transfer assistant that rings the person still says "You have an escalation call from a guest. Connecting you now." (shared with the manager transfer).

## The VAPI tool

Create it once per environment and attach it next to the existing tools (it is not a `transferCall` tool, so the one-transfer-tool limit doesn't apply). The `x-vapi-secret` header must be Daisy's `VAPI_ASSISTANT_SERVER_TOKEN` for that environment, the same value as the assistant's own `server.headers` (copy it from the assistant; never paste it in chat or docs). Without it Daisy ignores the request and the agent gets no result.

```json
{
  "type": "function",
  "function": {
    "name": "transferToNamedStaff_gather_prod",
    "description": "Connects the caller live to the team member they asked for by name. Only for a company support caller (Expedia, Booking.com, Airbnb, Vrbo, Google, Cloudbeds, Lighthouse or Dextr) who asked for Heather or Justin. Never for guests, and never for the manager on duty. If the result says the call was not transferred, take a message for a callback.",
    "parameters": {
      "type": "object",
      "properties": {
        "staff_name": {
          "type": "string",
          "enum": ["heather", "justin"],
          "description": "Who the caller asked for: heather or justin."
        }
      },
      "required": ["staff_name"]
    }
  },
  "server": {
    "url": "https://daisy-voice-svc.dextr.ai/webhook/vapi/event",
    "timeoutSeconds": 20,
    "headers": { "x-vapi-secret": "<the assistant's server x-vapi-secret>" }
  }
}
```

- DEV: `https://daisy-voice-svc.dev.dextr.ai/webhook/vapi/event`; Rohith's sandbox: `https://daisy-voice-svc.rohith.sandbox.dextr.ai/webhook/vapi/event`. Use a matching name suffix (`_dev`, `_sandbox_test`).
- Leave `async` off (the default): the agent waits for the result, which is how it learns that the transfer didn't happen. Daisy answers in well under a second (the control request took about 90 ms in prod).
- Don't add a `request-start` message to the tool: the transfer itself says "Transferring your call now.", and on the test calls the two lines played back to back.
- After attaching it to an assistant, load-check it: `POST /chat` with only `assistantId` must answer 201.

## Test it on DEV

1. Deploy the branch (your sandbox, or DEV after checking who else is using it).
2. On a DEV hotel with `transfer_fallback` on, add `named_contacts` with test phones you hold (never the real staff numbers).
3. Create the tool with the DEV URL, name and secret, attach it to that hotel's DEV assistant, and load-check it (`POST /chat` with the `assistantId` answers 201).
4. Call as a support caller asking for "Heather": the Daisy log shows `Received Vapi event type: tool-calls`, then `transferToNamedStaff:: Transferring call … to named contact "heather"`, and your Heather test phone rings. Answer it: you are connected to the caller.
5. Call again and decline or ignore it: the call comes back to the agent with the fallback message.
6. Switch the contact off (`"enabled": false`) and ask for Heather: nothing rings, the log says `Not transferring … no single enabled named contact`, and the agent offers to take a message.
7. Ask for the manager on duty: the manager transfer works as before (`handleTransferDestinationRequest`).
8. If step 4 shows no `tool-calls` request in the Daisy log, check the tool's `server.url` and secret first. Only if those are right, add `tool-calls` to the assistant's `serverMessages` and try again (Vapi's reference says a Function tool's server gets the webhook whenever the tool is called, so this should not be needed; Gather's assistants list only `end-of-call-report`, `status-update`, `session.created` and `transfer-destination-request`).
