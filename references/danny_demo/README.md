# Danny demo — The Harrison (Prod)

Source: [Google Doc](https://docs.google.com/document/d/1UiYbu2D4KHIp4GZhKP5K_LdJO3dKJHhxi8luCbtZy70/edit?usp=sharing)

Configuration snapshot of The Harrison production voice agent (Danny), copied December 5, 2026. Split into markdown files to match the document map.

## Files

| File | Contents |
| --- | --- |
| [01-overview.md](01-overview.md) | Agent role, identity/version, document map, core operating behavior |
| [02-system-prompt.md](02-system-prompt.md) | Full live system prompt (identity, style, tasks, policies in-prompt) |
| [03-first-message.md](03-first-message.md) | Exact spoken greeting |
| [04-kb.md](04-kb.md) | Knowledge base: property, policies, amenities, rooms |
| [05-models-voice-stack.md](05-models-voice-stack.md) | Transcriber, GPT-4.1, Elliot voice, LiveKit, Daisy backend |
| [06-call-settings.md](06-call-settings.md) | First message, silence/idle, interruptions, advanced call settings |
| [07-analysis-monitoring.md](07-analysis-monitoring.md) | Analysis plan, artifacts, monitors, webhooks, Caller Intent |
| [08-tools.md](08-tools.md) | Attached tools overview and behavior notes |
| [09-tool-schemas.md](09-tool-schemas.md) | Full sanitized JSON tool definitions |
| [10-phone-integration.md](10-phone-integration.md) | Twilio number +1 609-507-0161 and inbound routing |

## Related

- `../Hotel_reference_prompt/`: meta-prompter reference layout
- `../Hotel_config_harrison.md`: Harrison hotel config row
- `../dextr-agents/`: Danny + DOSS on Mastra
