# Change Requests

DOSS should be able to edit or change these agents completely. Below are examples of requests we receive today that we want DOSS to automate.

## Voice AI agent (Danny) + DOSS

### Escalation and routing

- Escalate to **different hotel managers at different times of day** when the escalate tool is called, and assign the ticket to the matching manager type.
- **Group bookings**: depending on the hotel, escalate, take a message, or apply a condition.
- **Configurable escalation conditions**, editable through DOSS. For example:
  - A particular guest calls three times
  - The call is about a reservation
- **Blacklist** people or phone numbers on the voice and text agents.

### Call insights

- Summarize any kind of voice AI calls for the last X days, for example calls where the guest dropped off because of price.
- "In the past 10 days, has anyone asked for XYZ?"

### Self-improvement

- When a guest asks something the agent doesn't know, it notes it, asks the owner, and then updates its own system prompt, or escalates to a human.

### Events, sales and availability

- Add **cross-selling** for a new event, such as a Thanksgiving dinner with a limited number of seats, alongside reservations.
- **Block reservations** when the hotel isn't accepting them. The agentic stack must be integrated with the PMS for this.
- **Add new hotel events**, which can be:
  - Reservation plus payment
  - Event plus a text message
  - Selling items
- A section for **promo codes and offers** the hotel is running.

### Booking and payment behavior

- Choose how the AI finds a caller's booking: name, phone number, or confirmation number.
- The phone AI says a short filler ("Gimme a sec...") before a knowledge-base lookup so callers don't hear silence.
- The guest agent resends the payment link after a CVV error.
- Fee amounts, deposits and refund rules.

## DOSS

- Debug payment issues: payments breaking, "why is this failing?"
- Send a link to add a given person.
- Add or remove hotel staff in the DOSS Telegram group and in notification and receipt emails.
- **Answer "What does our AI say about X?"**
- **Call forwarding rules**
- **Restaurant closures, holidays, private events and special hours**: the phone AI checks dates against these.
- **Escalate to the Dextr team** (escalate to a human).
- **Filler line during lookups** (staff only).
