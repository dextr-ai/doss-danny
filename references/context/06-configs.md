# Configs

## Proposed approach

- Each property's **SOPs live in a markdown file** that gets codified.
- The SOP file is **versioned** and split into **sections**.
- When a hotel wants a change (system prompt, knowledge base, configs or backend):
  1. DOSS updates the relevant section of the SOP file.
  2. The change is then applied to the agentic stack.
- System prompt and KB edits can be made directly: DOSS edits the existing system prompt or KB, or creates a new one.
- All values stay in one fixed file, the **FACTS file**.
- DOSS has skills for adding any config to any agent.

## Config requirements

- Rooms can have different:
  - Pet fee policies
  - Pet limits, or whether pets are allowed at all
  - Cancellation policies
  - Deposit policies
- Every config in `hotel_config_fields.md` must be:
  - Explainable by the client in natural language through DOSS
  - Editable through DOSS
  - Settable per room, with different rules for different rooms

## Examples

### Los Rios (listed as "Los Rios Campground" in the hotels file)

| Field | Value |
| --- | --- |
| Hotel ID | `8b1c2997-59c0-4855-82de-9315b285e6a1` |
| Config row ID | `d32169cd-bddb-47f3-8d82-09d93c62a3de` |
| Column | `pet_fee_configuration` |

- $15 per pet per night
- $5 per pet per night for unit groups 18150–18163
- Maximum of 2 pets per room

### Hotel Pension Anna

| Field | Value |
| --- | --- |
| Hotel ID | `5b55907f-d781-491b-ae69-2a26568b958c` |
| Config row ID | `de4073d8-8155-414f-8622-5404526fcd01` |
| Column | `initial_deposit_policy` |

- Stays of 1–2 nights: pay the first night plus tax
- Stays of 3 or more nights: pay a 50% deposit

## Reactivation config

We should be able to build workflows that win back guests who didn't book. Example:

1. A guest selects a king room but doesn't book because the price was too high.
2. We send them a text message. The message is customizable and can depend on conditions, for example: if more than 50% (or 30%) of king rooms are vacant, offer a set discount.
3. When the guest calls back or replies to the text to book, we check availability again and then offer the discount based on current availability.
