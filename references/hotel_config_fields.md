# `hotel_configurations` fields

One row per hotel in the `hotel_configurations` table holds that hotel's Daisy settings. An empty or null field means the feature is off and Daisy uses its default behaviour.

Source: `daisy-voice-agent-svc/websocket-server/src/types/hotelConfiguration.ts` and `models/HotelConfiguration.ts`.

| Field | Meaning |
|---|---|
| `id` | ID of the config row. |
| `hotel_id` | The hotel this row belongs to (`hotels.id`). |
| `created_at` | When the row was created. |
| `updated_at` | When the row was last changed. |
| `deleted_at` | Soft delete. Null means the row is active; lookups ignore rows where it is set. |
| `payment_configuration` | Auto-charging the guest's card before arrival: `auto_charge_days_before` (days before check-in), `auto_charge_time` (time of day), `auto_charge_max_retries` (Shift4 retries, default 3), `charge_at_booking` (Cloudbeds SDK hotels: charge the balance as soon as the card is attached). |
| `same_day_booking_configuration` | Same-day check-in rules: `cutoff_time` (HH:MM hotel time after which same-day bookings are refused), `allow_same_day_checkin` (false = no same-day bookings), `transfer_to_manager_for_same_day` (hand same-day bookings to a manager). |
| `onboarding_sms_configuration` | Pre-arrival text: `enabled`, `message_template`, `days_before_check_in` (default 1), check-in/out times, contact phones, and `room_config` (room number and door code per room type). |
| `last_daily_message` | State, not a setting. `message_id` and `date` of the daily check-in summary Daisy last posted in the hotel's chat group; used to delete and repost that day's summary when it changes. |
| `discount_settings` | Discount code texted after a call where the guest didn't book because of price: `expiry_days`, `note`, `discount_type`, `discount_value`. |
| `cancellation_policy` | `cancellation_deadline_days`: how many days before check-in a guest can still cancel. |
| `platform_fee_settings` | Dextr platform fee: `active`, `type`, `value`. |
| `sms_agent_enabled` | Turns the SMS agent on. When on, each call's summary is saved into the caller's SMS conversation as context for the SMS agent (the guest never receives it). |
| `terms_and_policy_config` | Payment page: `terms_and_conditions` (list of terms shown) and `enable_policy_signature` (guest must sign). |
| `length_of_stay_discount_policy` | `enabled` plus ordered `rules`; the first matching rule discounts the reservation. A rule can match on nights (`min_nights`, `max_nights`, `max_stay_nights`), room types (`unit_group_ids`), occupancy, `stay_days_of_week` and `excluded_night_ranges`, and gives a `discount_type` (percentage or flat) and `discount_value`. |
| `initial_deposit_policy` | How much to collect at booking. `enabled` plus ordered `tiers` matched by night count (`min_nights`, `max_nights`). `deposit_type`: `first_night_plus_tax`, `first_night_plus_tax_plus_fee`, `percentage` or `flat`, with `value`. A 100% tier means full payment upfront, so modifications are charged immediately. |
| `pet_fee_configuration` | Pet fee: `strategy`, `fee_amount`, `max_pets_per_room`, discounted fee for some room types, per-room-type overrides, and the PMS item ID for the fee (Mews or Cloudbeds). |
| `reservation_date_policy` | Bookings far in the future: `date_offset_days` (for example 180) and `reservation_policy` (`escalate_to_manager` or `not_allowed`) for check-ins beyond that. |
| `negative_sentiment_followup_enabled` | When true, a call that ends with negative sentiment gets an automatic follow-up text offering help or a call back. |
| `check_in_check_out_configuration` | Check-in and check-out times (HH:MM, e.g. `15:00` / `11:00`). |
| `processing_fee_percentage` | Card processing fee percentage added to bookings. |
| `rate_code_config` | Which PMS rates the agent quotes and books: `allowed` rate codes, `full_deposit` codes (pay in full upfront), and Cloudbeds options (`public_rate_plans`, `include_rate_plans`, `exclude_rate_plans`, `promo_codes`, `quote_all_rate_plans`, tax include/exclude lists, `tax_rounding`). For Mews, `book_without_payment` lists rates an email guest can book with no payment. |
| `call_forwarding_configuration` | Where a transfer to the manager rings. `enabled`; `default_phone_number` (used when no rule matches); `rules` (each with `phone_number`, `priority` where higher wins, `enabled`, and `conditions`: `specific_dates`, `days_of_week`, `time_range` in hotel time); `transfer_fallback` (if the manager doesn't answer, the guest returns to Daisy, which says `message` and takes a message). Optional extras: `named_contacts` (transfer to staff by name), `emergency_phone_alert`, `same_day_booking_phone_alert`, `urgent_alert` (keeps calling managers and backups until someone confirms), `business_inquiry_sms`, `loyal_guest` (counts a caller's past stays). |
| `api_token` | Encrypted PMS API token (AES-256-GCM, `iv:authTag:ciphertext`). |
| `escalation_report_configuration` | Daily report of open escalations: `reporting_time` (hotel time), `period_hours` (look-back window), `cron_window_minutes` (how often the job runs; must match the EventBridge schedule), `reminder_delay_minutes` (gap between reminders), `reminder_resend_count` (max reminders per escalation), `allowed_emojis` (reactions that mark an escalation done). |
| `enable_manager_barge_in` | When true, a manager can take over a guest conversation directly (DIRECT routing mode). |
| `addon_modification_allowlist` | Add-on IDs that don't stop a guest from modifying a reservation; any other add-on blocks modification (Stayntouch). |
| `hotel_rates` | Cached list of the hotel's rates from the PMS (Stayntouch). |
| `pet_policy_configuration` | `pet_friendly_unit_group_ids`: room types that allow pets. When a guest has pets, only these room types are offered. |
| `followup_payment_link_configuration` | Following up on unpaid payment links: `enabled`, plus an optional availability check (`threshold_check_enabled`, `min_available_rooms_threshold`, `threshold_occupancy_mode`). |
| `dextr_pms_source_id` | ID that marks Dextr as the booking source in the hotel's PMS (for example a Cloudbeds `sourceID`). |
| `transcript_agent_url` | n8n webhook that adds texts sent by the voice agent to the SMS agent's transcript. |
| `escalation_agent_url` | n8n webhook that sends a manager's reply (for example from Telegram) back to the guest. |
| `payment_account_id` | The hotel's Stripe Connect account ID. |
| `twilio_configuration` | The hotel's own Twilio account SID and auth token, stored encrypted. |
| `external_auth_config` | Encrypted service credentials: PMS `apiToken`, Authorize.Net, RemoteLock tokens, OAuth client ID/secret, Calry/Opera settings, Stayntouch instance, Cloudbeds payment SDK. |
| `threeDS_config` | `enabled`: 3D Secure for Shift4 card authorizations. |
| `manager_routing_timeout_seconds` | How long manager-direct mode lasts for this hotel; null uses the global default. |
| `door_lock_config` | Door and lockbox codes: `source_of_truth` (`daisy` or `alfred`), Cloudbeds custom field for the code, `lockbox_log` (Dropbox Excel log), `room_number_overrides`, `lockbox_balance_policy` (refuse or allow when a balance is owed), `code_sms` (also text the code), `guest_verification` (`caller_id` or `sms_code`), `email_enabled`, `text_session_types`, `parking_registration_url`. |
| `cross_sell_configuration` | Offer sister hotels when this one is full: `enabled`, `sister_properties` (nearest first, with name, distance, phone, website), `check_all_sister_properties`, `timeout_ms`. |
| `slack_configuration` | Slack workspace where the Daisy bot is installed, for hotels that get notifications in Slack (encrypted bot token, team, scopes, install and disable dates). |
| `availability_sheet_url` | Google Sheet with the property's opening hours and blocked dates, read by the date-check tool. |
| `source_code_cancellation_rules` | Booking source codes the agent must not cancel or modify: `block_ota` (refuse) and `transfer_to_desk` (send to staff). Any other source is treated as a direct booking. |
| `payment_link_expiry_notification` | Tell the hotel when a guest's payment link expires unpaid: `enabled`, `recipient_email`, `cc_emails`, `send_escalation` (post in the alerts chat). |
| `use_default_sms_number` | When true, texts go out from Dextr's shared default number instead of the hotel's own number. |
| `message_email_copy` | Email a copy of every message the agent takes (calls, texts, web chat): `enabled`, `recipient_email`, `cc_emails`. |
| `guest_memory_configuration` | Remember returning guests by phone number: `enabled`, `greet_by_name` (default true), `retention_days` (default 365), `voice_assistant_id` (the VAPI assistant that answers calls). |
