# Same-day booking phone alert

When a guest books a stay that starts **today**, the booking is posted in the hotel's alerts channel as usual ("Booking Confirmed"). A hotel can also have the manager on duty **phoned** when that happens in the afternoon, with a short recorded message (not a transfer):

> A same-day booking just came in at The 1850 for Ada Lovelace, Adventurer King.

Used by: Gather Hospitality (Trevor, Nov 15: "Same-day bookings from 12:00 PM to 5:00 PM: keep the Slack post, and also place a phone call to the manager on duty … Managers are often out checking rooms in the afternoon and away from Slack"). Same-day bookings before noon are only posted; same-night bookings after 5 PM are stopped by the agents' prompts, not by Daisy.

It is **off for every hotel** until its configuration turns it on.

## When it phones

At the moment Daisy posts the "Booking Confirmed" alert, in the same function, so the call and the post come from the same event. For Gather (Cloudbeds SDK) that is after the guest pays on the secure link: `processCloudbedsPaymentAndCreateReservations` (one room) or `processCloudbedsSubReservation` (2+ rooms) books the rooms in Cloudbeds, attaches (and, with `charge_at_booking`, charges) the card, then calls `sendZeroDepositCardCaptureConfirmationNotifications`. Creating the pending booking and texting the link phones no one; a card Cloudbeds refuses books nothing and phones no one.

Every "Booking Confirmed" post calls `RoomReservationService.phoneManagerIfSameDayBooking`:

| Post | Flows |
|---|---|
| `sendZeroDepositCardCaptureConfirmationNotifications` | Cloudbeds SDK, Shift4 / Authorize.Net / Mews card capture (no deposit) |
| `sendPaymentSuccessNotifications` | Deposit paid at booking: Shift4, Authorize.Net, Opera, Mews |
| `sendNoPaymentBookingTelegramNotification` | No-payment hotels (`NOT_APPLICABLE`), ResNexus card |
| `StripeWebhookService` (`payment_intent.succeeded`, setup session completed) | Stripe |

So calls, texts, web chat and email bookings are all covered: they all confirm through these.

`EmergencyPhoneAlertService.alertSameDayBooking` then decides, in this order:

1. `same_day_booking_phone_alert.enabled` is not `true`: nothing (no log, no KPI: every booking of every hotel comes here).
2. No room of the booking has `check_in` = today in `hotels.timezone`: nothing (`not_same_day`, logged).
3. The hotel's local time is outside `time_range` (default `12:00`–`17:00`, so 12:00 to 16:59): nothing (`outside_hours`, logged).
4. Otherwise it phones the manager exactly like the [emergency phone alert](emergency-phone-alert.md): the number a transfer would ring now (`CallForwardingHelper.resolveForwardingNumber` on the hotel's rules and `default_phone_number`), from the hotel's own AI number, with a transient VAPI assistant that reads the message, leaves it on voicemail and hangs up after "Goodbye". Same refusals (`no_manager_number`, `manager_number_is_hotel_line`), failures (`ai_number_not_in_vapi`, `call_failed`) and VAPI timeouts (4 s lookup, 6 s call).

One call per booking: the main guest (the first room's guest, `BK123` / `BK123_1`) and every room arriving today ("Adventurer King"; "2 rooms, King Suite"; "3 rooms: 2 King and 1 Queen"). A repeat for the same booking within 10 minutes phones no one (`already_alerted`).

It is fire-and-forget: the booking, the post and the guest's SMS never wait for it, and nothing it does can fail them. Failures are logged (`EmergencyPhoneAlertService: …` with `alert: "same_day_booking"`, the hotel and booking ids and the manager's last 4 digits; never the guest's name or a full number) and counted.

## Configuration

Per hotel, inside `hotel_configurations.call_forwarding_configuration`, next to `emergency_phone_alert`:

```http
PUT /api/hotel/<hotel id>/configuration
Authorization: Bearer <admin or superadmin JWT>
Content-Type: application/json

{
  "call_forwarding_configuration": {
    "same_day_booking_phone_alert": {
      "enabled": true
    }
  }
}
```

The `PUT` is merged key by key with the stored `call_forwarding_configuration`, so this keeps the transfer rules and `emergency_phone_alert`. `"same_day_booking_phone_alert": null` turns just this alert off.

| Field | Required | Meaning |
|---|---|---|
| `enabled` | yes | `true` turns it on. `false`, missing or `null`: no calls. |
| `message` | no | What the manager hears, at most 600 characters. `{hotel_name}` is replaced with `hotels.name`, `{guest_name}` with the main guest's name (or "a guest") and `{room_type}` with the rooms arriving today (or "a room"). " Goodbye." is added if it doesn't say "goodbye" (that word hangs up the call; say it only at the end). Default: `This is the AI assistant for {hotel_name}. A same-day booking just came in at {hotel_name} for {guest_name}, {room_type}. Again: a same-day booking for {guest_name}, {room_type}, arriving today. The details are in the hotel's alerts channel. Goodbye.` (said twice for the reason in [Tested on a real call](emergency-phone-alert.md#tested-on-a-real-call)). |
| `time_range` | no | `{ "start": "HH:MM", "end": "HH:MM" }`, 24-hour hotel time, `end` excluded (an `end` before `start` spans midnight). Default `{ "start": "12:00", "end": "17:00" }`. |
| `phone_number_id` | no | The VAPI Phone Number id (uuid) of the hotel's AI number. Missing: looked up by `hotels.assistant_phone_number` and cached, as for the emergency alert. |

Call forwarding itself must be on (`call_forwarding_configuration.enabled: true`) with a `default_phone_number`, as for any hotel whose agent transfers to the manager on duty. No VAPI tool or prompt change is needed: Daisy places the call itself.

The guest's name and room types come from the booking as Daisy stored it. Before they're read out, markup is dropped, any run of 5 or more digits is read as "a number" and "goodbye" as "bye".

## KPIs

`contextName` `EmergencyPhoneAlertService.alertSameDayBooking`, `clientId` the hotel's assistant number:

- `escalation.same_day_booking_phone_alert.placed`: VAPI accepted the call.
- `escalation.same_day_booking_phone_alert.refused`: a same-day booking in the hours phoned no one by design (`no_manager_number`, `manager_number_is_hotel_line`).
- `escalation.same_day_booking_phone_alert.failed`: `ai_number_not_in_vapi` or `call_failed`.

Bookings for other days, outside the hours or at hotels without the alert are not counted.

## Testing

- Unit: `src/services/escalation/__tests__/emergencyPhoneAlertService.test.ts` (`alertSameDayBooking`: off, hours, hotel timezone, multi-room, message, one call per booking, failures; `roomsBooked`, `sameDayBookingAlertMessage`), `src/services/roomReservation/__tests__/cloudbedsCardSubmissionFlow.test.ts` (the Cloudbeds SDK confirmation hands the booking to the alert; a refused card doesn't; a failed alert doesn't fail the booking), `src/controller/__tests__/hotelController.callForwardingConfig.test.ts` (the `PUT` merge and validation).
- A real call: on DEV, turn it on for a test hotel whose `default_phone_number` (no rules) is another agent's DEV AI number, book a room for today between 12:00 and 17:00 hotel time (or set `time_range` to include now), pay the link, and read the call back with `GET https://api.vapi.ai/call/<id>` (the log line `EmergencyPhoneAlertService: phoning the manager on duty` has the `callId`). Never test against a real manager's phone without their OK.
