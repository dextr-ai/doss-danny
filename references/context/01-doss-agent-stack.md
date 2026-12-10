# DOSS + Agent Stack

## Goal

Plan **DOSS** (personal assistant) and the **agentic stack** (voice and text agents).

- We have a voice agent (on **Vapi**) and a text agent. Both will be rebuilt.
- The agentic stack will be built on **Mastra**.
- DOSS runs as a Mastra agent on top of the voice and text agent stack.
- DOSS is a personal agent that can **change the agentic stack**. It should be able to make every possible change:
  - Update the system prompt
  - Update the knowledge base of the agents
  - Update existing configs and create new ones
  - Change the backend
  - Build mini apps using connectors
  - Write code

## Stack components

- **Dextr MCP**: call transcripts, agent metrics, overall dashboards, call insights, evals, bookings, SMS logs
- **Hotel PMS MCP**: the hotel's property management system
- **Twilio and payment gateway MCP / tools**
- **Dextr ERP/PMS for the hotel**: for anything the hotel's PMS has no API for
- **Code common to all hotels**
- **Code unique to each hotel**
- **Vapi-style dashboard** to edit system prompts, KBs and facts directly, synced with the agents
- **Configs** that are easy to edit and that DOSS can create, covering how the agents calculate things (pet policy, reservations, integrated directly with the PMS through APIs). See `hotel_config_fields.md` for reference.
- **Backend** to calculate those things
- **Observability** for the voice agents
- **Deep evals** (future)
- **Twilio** for sending texts
- **Stripe** for sending payment links
- **The PMS's own payment process**: Cloudbeds payment SDK or ResNexus payment
  > For ResNexus, the link only collects card details and the resort charges the card. Only the wording was wrong.

## What a hotel voice agent does

- **Room bookings**, including the payment link flow
- **Events** at the hotel (Thanksgiving dinner, Christmas dinner, and so on)
  - Spots can be limited or unlimited
  - Fully configurable: send a payment link or escalate to a manager
  - DOSS asks for the details and configures the event in the events section
  - We will add skills that show how to add different kinds of events to the voice agents. DOSS should be able to attach tools to the voice agents so they can accept events.
- **FAQs**: guests call and ask the agent about the hotel

## Agent prompt structure

Each voice agent has:

- A system prompt that **can** be edited
- A system prompt that **cannot** be edited
- A knowledge base that **can** be edited
- A knowledge base that **cannot** be edited
- Facts

The system prompt, KB and facts are split into sections (editable and non-editable, each separated into its own section). Prompting uses the **meta prompter**. See the `Hotel_reference_prompt` folder for reference.

## Dextr ERP/PMS for the hotel

This has two parts:

1. **Missing PMS APIs**: some data the PMS has no API for lives in Dextr's ERP/PMS for that hotel.
2. **Selling things the PMS can't sell through an API**: events or retail items with limited or unlimited units, such as:
   - Late or early checkout
   - Gift certificates
   - Seats for Thanksgiving dinner

DOSS will have skills for adding a specific event to the text agents, including a skill to add it in a way that lets the agent cross-sell or upsell it.

### Getting PMS-only data into Dextr PMS

Much of what Dextr has no API for still exists in the hotel's PMS. We need to scrape it into **Dextr_Hotel_PMS** so the voice agent can read it from the Dextr_Hotel_PMS APIs.

| Example | Problem | Options |
| --- | --- | --- |
| Offers | The hotel runs offers on its PMS and there is no way to update the agents | Configure Dextr PMS to scrape ResNexus offers, or ask owners to update Dextr PMS too |
| Pet fees | No API to add a pet fee to a guest booking. Every room has a different pet policy. | Scrape the pet policy rules from the PMS, or ask owners to also update them in Dextr PMS |
| Gift cards and retail | No API for gift cards or retail items, though ResNexus has them | Ask owners to add them in Dextr PMS, or scrape them from the PMS |

## DOSS

- Talks with a **non-technical hotel owner**, works out what they want changed, asks clarifying questions, then makes the change.
- Changes can be: system prompt, knowledge base, configs, backend, mini apps built with connectors, code.
- **Raises a PR or escalates to a human** ([Mastra human-in-the-loop](https://mastra.ai/docs/agents/human-in-the-loop)).
- Its skills keep being updated so it gets better at its work.
- **Self-improving**: it saves skills for things it is taught, like Hermes.
- Uses a heavy coding framework for writing code, such as [Mastra Code](https://code.mastra.ai/) or [Mastra Factory](https://mastra.ai/factory).
- Usable from **Slack** ([Mastra Slack channel](https://mastra.ai/integrations/channels/slack)).
- Creates a **ticket for every request**. Each ticket ends resolved or unresolved.
- We can tell DOSS the steps for a task and it saves them as a skill.

## Voice AI agent (Danny)

- The current voice AI stack is on **Vapi**. The current agent is in the reference hotel stack (`daisy-voice-agent-svc-reference`).
- Mastra workflows can be introduced where needed ([Mastra workflows](https://mastra.ai/docs/workflows/overview)).
- **Personalization**: when a guest calls from a number, before picking up we should have the context of their previous calls and their bookings in the PMS or OTAs, if possible.
- **Tool-first prompting**: the system prompt says "call the ABC tool" for a task instead of embedding the logic.
- **"I will take a message" flow**: the owner replies in Slack and the guest receives the reply by text message.
- **Escalation section**: a separate section lists when to escalate the call, for example:
  - Booking a room from a wedding block
  - Modifying a booking made through the website or an OTA
  - Reserving the hotel restaurant when no restaurant reservation PMS is attached (there should be a skill for this)
- Restaurant reservations can also connect to a restaurant reservation PMS.
