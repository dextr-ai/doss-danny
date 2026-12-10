# Notes: Sneha

## Early check-in flow

```
Request to manager
  → change the price option
  → manager approval
  → payment link sent to the guest
  → Chrome user (browser automation)
  → update in ResNexus
```

## Check-in and check-out messaging

We get check-out times by web scraping, then trigger messages through Alfred at check-in, check-out and other times.

## Per-room configuration

Every room is configured differently.

- Each room can have its own **pet policy**, **deposit policy** and **refund policy**.
  - These live in the hotel config, stored in our code, because we don't get them from the PMS.
  - Hotels change them in the PMS and then want the same change in our agent stack through DOSS.
  - Example owner request: when sending the API push to ResNexus, set the guest count to the number of people the guest mentioned **plus** the number of pets.
- That config is used to show the **total amount** to the guest in the payment link.
- Because there are no APIs for pet policies or add-ons:
  1. Store them first in Dextr PMS.
  2. Use browser automation to open the guest in the PMS and add the extra pets and add-ons they purchased.

## Door codes

A property may or may not have door locks. There are three ways to get door codes:

1. **RemoteLock integration** in the PMS (Settings → Integrations marketplace → RemoteLock), then a RemoteLock API lookup.
2. **Fixed codes** sent by message.
3. **Scrape** the front desk section for the door lock codes.

## Room preferences and cross-selling

Hotels want to set which rooms to sell first based on what the guest asks for, and they also want to cross-sell. For example:

- A guest asks for a room for X people and Y pets: suggest these rooms.
- A guest is booking an RV spot: ask the RV size, then suggest spots in the preferred order.

## Payment via API

We only have the APIs that OTAs get, plus a way to collect a credit card and push it to ResNexus. ResNexus then collects the payment for the reservation.

## Agent design principle

Agents get information by **calling tools**. Calculations and information don't go directly in the system prompt.

## SMS links

Sometimes we need to send by SMS:

- A link to the **property map**
- A link to **directions** to the property

## ResNexus scraping sources

- **Front desk**: scrape recent reservations in the PMS (the list of all reservations).
- **Inventory management**: ResNexus inventory holds the inventory for all add-ons.

## Booking rules and events

- **Events on specific days**: on some days there is a wedding or event at the hotel, and guests call to ask about it.
- **Group bookings and wedding blocks**: if the call is about a group booking (more than X rooms) or a wedding block, take a message for the manager or transfer to the manager right away.
- **Minimum stay**: some properties require a minimum of X nights (for example, 2 nights), either always or for a specific date range.
- **Seasonal closures**: some hotels close fully for months because of snow or certain events.
