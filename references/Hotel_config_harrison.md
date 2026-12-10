# Hotel config: Harrison

Converted from `Hotel_config_harrison.csv`, one row of the `hotel_configurations` table. *(empty)* means the field is not set. Field meanings are in [hotel_config_fields.md](hotel_config_fields.md).

| Field | Value |
|---|---|
| `id` | `035c8196-b8e4-4c50-b4f2-eebcb209c8d2` |
| `hotel_id` | `394b63c5-bb03-458e-9f49-9c86b9c161ff` |
| `payment_configuration` | JSON, see [below](#payment-configuration) |
| `created_at` | `2026-02-11 12:23:23.585 +0530` |
| `updated_at` | `2026-12-08 02:18:49.545 +0530` |
| `deleted_at` | *(empty)* |
| `same_day_booking_configuration` | JSON, see [below](#same-day-booking-configuration) |
| `onboarding_sms_configuration` | `{}` |
| `last_daily_message` | JSON, see [below](#last-daily-message) |
| `discount_settings` | *(empty)* |
| `cancellation_policy` | *(empty)* |
| `platform_fee_settings` | *(empty)* |
| `sms_agent_enabled` | `true` |
| `terms_and_policy_config` | *(empty)* |
| `length_of_stay_discount_policy` | *(empty)* |
| `initial_deposit_policy` | JSON, see [below](#initial-deposit-policy) |
| `pet_fee_configuration` | *(empty)* |
| `reservation_date_policy` | *(empty)* |
| `negative_sentiment_followup_enabled` | `false` |
| `check_in_check_out_configuration` | *(empty)* |
| `processing_fee_percentage` | *(empty)* |
| `rate_code_config` | *(empty)* |
| `call_forwarding_configuration` | JSON, see [below](#call-forwarding-configuration) |
| `api_token` | *(empty)* |
| `escalation_report_configuration` | JSON, see [below](#escalation-report-configuration) |
| `enable_manager_barge_in` | *(empty)* |
| `addon_modification_allowlist` | *(empty)* |
| `hotel_rates` | *(empty)* |
| `pet_policy_configuration` | *(empty)* |
| `followup_payment_link_configuration` | *(empty)* |
| `dextr_pms_source_id` | *(empty)* |
| `transcript_agent_url` | `https://n8n.dextr.ai/webhook/harrison-prod-update-sms-agent-transcript` |
| `escalation_agent_url` | `https://support-ops.dextr.ai/webhook/sms/manager-escalation-response` |
| `payment_account_id` | `acct_1T6mNaRRhyZq86yh` |
| `twilio_configuration` | `845d78a6210e9582f5484f15:939631c4c08791ff1074e568fb8af9b0:37ee2fbfe77cc6f5021faed675a23b637ab666bb9d9cfa8fc078c3f8299f8efe95b356637ada811c9354396f120eacd25a1838b9b2c58767ea2dfa6dc911b4ff512101e70434079af47619d54abee1a41ecf0a17c96185bd8a4e074e4235a9b6b76ed875bfb7b78f69a7a636ad3f` |
| `external_auth_config` | *(empty)* |
| `threeDS_config` | *(empty)* |
| `manager_routing_timeout_seconds` | *(empty)* |
| `door_lock_config` | *(empty)* |
| `cross_sell_configuration` | *(empty)* |
| `slack_configuration` | *(empty)* |
| `availability_sheet_url` | *(empty)* |
| `source_code_cancellation_rules` | *(empty)* |
| `payment_link_expiry_notification` | *(empty)* |
| `use_default_sms_number` | `false` |
| `message_email_copy` | *(empty)* |
| `guest_memory_configuration` | *(empty)* |

## JSON fields

### payment_configuration

```json
{
  "auto_charge_time": null,
  "auto_charge_days_before": null
}
```

### same_day_booking_configuration

```json
{
  "cutoff_time": "23:30",
  "allow_same_day_checkin": true
}
```

### last_daily_message

```json
{
  "message_id": 2691,
  "date": "2026-12-04"
}
```

### initial_deposit_policy

```json
{
  "tiers": [
    {
      "value": 100,
      "max_nights": null,
      "min_nights": 1,
      "deposit_type": "percentage"
    }
  ],
  "enabled": true
}
```

### call_forwarding_configuration

```json
{
  "rules": [
    {
      "id": "1a7754cd-1196-4cdd-9e7e-6db6e54e7d32",
      "label": "Mary MOD 2026-12-07 07:00-20:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "20:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-07"
        ]
      },
      "phone_number": "+16092710715"
    },
    {
      "id": "3da9dc19-23f8-4c99-a8da-faa17954a882",
      "label": "Mary MOD 2026-12-08 07:00-19:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "19:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-08"
        ]
      },
      "phone_number": "+16092710715"
    },
    {
      "id": "36720d41-ca40-4fdb-a254-5a3c09b6a832",
      "label": "Mary MOD 2026-12-09 07:00-19:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "19:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-09"
        ]
      },
      "phone_number": "+16092710715"
    },
    {
      "id": "1c6614c9-02f9-426a-89c9-ed7d9e640311",
      "label": "Mary MOD 2026-12-10 07:00-20:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "20:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-10"
        ]
      },
      "phone_number": "+16092710715"
    },
    {
      "id": "450a930a-388f-4c0f-b1f8-da57b3ed55ca",
      "label": "Clive MOD 2026-12-11 07:00-20:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "20:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-11"
        ]
      },
      "phone_number": "+16098464386"
    },
    {
      "id": "3d7bbffa-176b-4083-881b-6e1960c08870",
      "label": "Clive MOD 2026-12-12 07:00-20:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "20:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-12"
        ]
      },
      "phone_number": "+16098464386"
    },
    {
      "id": "4172ad9a-f45e-464f-89e4-43b64ad39c58",
      "label": "Clive MOD 2026-12-13 07:00-20:00 ET",
      "enabled": true,
      "priority": 10,
      "conditions": {
        "time_range": {
          "end": "20:00",
          "start": "07:00"
        },
        "specific_dates": [
          "2026-12-13"
        ]
      },
      "phone_number": "+16098464386"
    }
  ],
  "enabled": true,
  "transfer_fallback": {
    "enabled": true,
    "message": "Sorry, the manager couldn't pick up right now. I can take a message and have them call you back. Can I get your full name?"
  },
  "default_phone_number": "+16098464386"
}
```

### escalation_report_configuration

```json
{
  "period_hours": 24,
  "allowed_emojis": [
    "👍"
  ],
  "reporting_time": "19:00",
  "cron_window_minutes": 20,
  "reminder_resend_count": 1,
  "reminder_delay_minutes": 180
}
```
