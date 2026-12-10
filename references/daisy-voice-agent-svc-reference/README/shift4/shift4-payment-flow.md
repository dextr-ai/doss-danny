# Dextr × Shift4 Payment Integration Flow

This document describes how Dextr's Daisy Voice Agent platform integrates with
Shift4 for (1) initial deposit collection at the time of booking, (2) delayed
auto-charges for the remaining balance, and (3) refunds initiated from the
Dextr internal dashboard.

Legend:
- **Dextr Voice Agent** – AI agent that speaks/texts with the guest.
- **Dextr Backend** – Node.js / NestJS service (`daisy-voice-agent-svc`).
- **Dextr Frontend** – Guest-facing web form that hosts the Shift4 i4Go iframe.
- **Dextr Dashboard** – Internal web app used by hotel staff.
- **Shift4** – Shift4 Payments Platform (i4Go + REST Transactions API).

---

## 1. End-to-end overview

```mermaid
flowchart TD
    subgraph Guest["Guest channel (Voice/SMS)"]
        G1[Guest calls / texts hotel]
    end

    subgraph Dextr["Dextr Backend"]
        B1[Voice/SMS Agent returns<br/>availability & quote]
        B2[Guest selects room<br/>& confirms booking]
        B3[Generates payment link and sends it to the guest via text]
    end

    subgraph Frontend["Dextr Frontend (payment link)"]
        F1[Guest fills personal<br/>& billing details]
    end

    G1 --> B1 --> B2 --> B3 --> F1
    F1 --> P[Initial Deposit Flow<br/>see section 2]
    P --> D[Delayed Charge Flow<br/>see section 3]
    D --> R[Refund Flow<br/>see section 4<br/>manual, on demand]
```

---

## 2. Initial deposit scenario

Triggered when the guest submits personal/billing details on the Dextr
secure page. The backend pre-authorizes with Shift4, the frontend renders
the i4Go iframe, and on card submission the backend finalizes with a
Sale/Purchase call.

Code references:
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/roomReservation/roomReservationService.ts:3110-3184` – `handleShift4PreAuthorization`
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/roomReservation/roomReservationService.ts:3193-3338` – `processShift4InitialDepositAndCreateReservations`
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/shift4/shift4Service.ts:83-162` – `preauthorizeClient`
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/shift4/shift4Service.ts:164-177` – `saleTransaction`
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/shift4/shift4Service.ts:425-477` – `generateAccessToken`

```mermaid
sequenceDiagram
    sequenceDiagram
    autonumber
    participant Guest
    participant FE as Dextr Frontend
    participant BE as Dextr Backend
    participant S4 as Shift4

    Note over BE,S4: Access token is obtained per hotel and cached.

    Guest->>FE: Open Dextr payment page
    FE->>BE: Submit personal + billing details
    BE->>BE: Validate customer data
    BE->>BE: Load hotel accessToken

    Note right of BE: Pre-authorization 3DS + Card Verify
    BE->>S4: POST i4Go preauthorizeClient<br>steps = [3DS_STANDALONE, CARD_VERIFY] cardOnFile.type = S01
    S4-->>BE: i4go_accessblock, i4go_i4m_url, i4go_responsecode

    BE-->>FE: Pre-auth response: accessblock, i4m_url, response_code
    FE->>FE: Render Shift4 i4Go iframe using accessblock
    Guest->>FE: Enter card in iframe and submit
    FE-->>BE: iframe response

    Note right of BE: Finalize initial deposit
    BE->>BE: Build sale request: cardOnFile.type = S01, token = i4go_uniqueid, hotel special code = 3, etc.
    BE->>S4: POST /transactions/sale
    alt Approved
        S4-->>BE: responseCode = 'A'/'C'
        BE->>BE: Payment = COMPLETED, Reservation = CONFIRMED<br>Record payment in Stayntouch
        BE-->>FE: Success
    else Declined
        S4-->>BE: Non-approval responseCode (e.g. D, host reason 77)
        BE->>BE: payment FAILED, classifyShift4Decline
        BE-->>FE: 402 { errorCode: AVS_DECLINED or CARD_DECLINED, message }
        FE->>Guest: Show the message in the error banner
    else Error
        S4-->>BE: Comm-error code
        BE->>BE: payment FAILED, cleanup
        BE-->>FE: Failure
    end

    Note over BE,S4: On HTTP timeout, 504, or known communication error <br>codes, backend invokes GetInvoice flow. See section 5.
```

### Decline messages shown to the guest

Shift4 only, for now: only the Shift4 initial deposit
(`processShift4InitialDepositAndCreateReservations`) throws this error, and only the
Shift4 adapter on the payment page (dextr-public) reads `errorCode`. Other
providers keep their own error handling.

When the sale comes back with any response code other than `A`/`C`:

1. `classifyShift4Decline` (`websocket-server/src/services/shift4/classifyShift4Decline.ts`)
   picks the decline type:
   - `AVS_DECLINED` if any of these hold. Shift4 reports an AVS decline in
     different shapes, so all are checked:
     - `hostResponse.reasonCode` is `77`, or `hostResponse.reasonDescription`
       mentions "AVS" (e.g. `AVS value N not accepted.`). This is what prod
       merchants (Stoney Creek) return.
     - `authorizationCode` starts with `AVS(` (e.g. `AVS(N)`). The Shift4
       sandbox returns this with no `hostResponse`.
     - There is no `hostResponse` and `avs.valid` is `N`. The sandbox sometimes
       returns only this.
     - `responseCode` is `f` (AVS/CSC failure, only returned when
       `POSHANDLEAVSFAIL` is sent). `f` with `avs.valid = Y` is a CSC failure
       and counts as `CARD_DECLINED`.
   - `CARD_DECLINED` for everything else, including a non-AVS host reason
     (e.g. `05 Do not honor`) even when the AVS result also failed.
2. The service marks the payment FAILED (skipped when it is already FAILED, so a
   retry on the same link gets the same decline instead of an invalid-status
   error), sends the "Payment Failed" alert with a `Reason:` line (e.g.
   `D / AVS N / 77: AVS value N not accepted.`), and throws `PaymentDeclinedError`
   (`websocket-server/src/errors/PaymentDeclinedError.ts`).
3. `POST /shift4/card-token` returns **HTTP 402**:
   ```json
   { "statusCode": 402, "errorCode": "AVS_DECLINED", "message": "...", "paymentId": "...", "invoiceId": "..." }
   ```
4. The payment page (dextr-public, `src/pages/Payment/providers/shift4.ts`) shows
   `message` in the red error banner when `errorCode` is `AVS_DECLINED` or
   `CARD_DECLINED`. Any other error shows "Failed to complete payment. Please try
   again." so internal backend text never reaches the guest.

| errorCode | Message shown to the guest |
|---|---|
| `AVS_DECLINED` | Address verification failed. Please check your billing address and ZIP code, or use a different card. |
| `CARD_DECLINED` | Your card was declined. Please try again or use a different card. |

To change the wording, edit `AVS_DECLINED_MESSAGE` / `CARD_DECLINED_MESSAGE` in
`PaymentDeclinedError.ts`. The frontend shows whatever the backend sends.

The guest-facing message never includes the raw Shift4 host text or card data.
The full response (AVS result, host reason code and description, invoice) is in
the decline log line `Advance payment collection failed for payment ...`.

---

## 3. Delayed charge scenario (auto-collect remaining balance)

After the initial deposit, the remaining amount is auto-charged per the
hotel's collection schedule using the stored card-on-file credentials
(`transaction_id`, tokenized PAN, expiration). Scheduler runs every
~5 minutes.

Code references:
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/roomReservation/roomReservationService.ts:3800-3963` – `processShift4DelayedCharge`
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/roomReservation/roomReservationService.ts:3971-4163` – `processShift4AutoCharges`

```mermaid
sequenceDiagram
    autonumber
    participant Scheduler as AWS Scheduler<br>(5 min intervals)
    participant BE as Dextr Backend
    participant S4 as Shift4
    participant Guest

    Scheduler->>BE: Trigger remaining amount auto-collection

    loop For each booking group
        BE->>BE: Build sale request: cardOnFile.type = U02, cardOnFile.transactionId = stored ID,<br> hotel.specialCode = 4, token.value = stored token, etc.

        BE->>S4: POST /transactions/sale
        alt Approved
            S4-->>BE: responseCode = APPROVED ('A'/'C')
            BE->>BE: Payment = COMPLETED<br>Record payment in Stayntouch
            BE->>Guest: SMS notification. Remaining balance charged.
        else Declined or Comm error
            S4-->>BE: Non-approval or error
            BE->>BE: Log failure, keep payment pending, surface for manual review
        end
    end
        Note over BE,S4: On HTTP timeout, 504, or known communication error <br>codes, backend invokes GetInvoice flow. See section 5.
```

---

## 4. Refund scenario (manual, via Dextr dashboard)

Hotel staff initiate partial or full refunds from Dextr's internal
dashboard. The backend calls Shift4's Refund transaction API using the
stored card token and the original invoice ID.

Code reference:
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/payment/paymentService.ts:1240-1455` – `initiateShift4Refund`
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/shift4/shift4Service.ts:179-192` – `refundTransaction`

```mermaid
sequenceDiagram
    autonumber
    participant Staff as Hotel Staff
    participant DB as Dextr Dashboard
    participant BE as Dextr Backend
    participant S4 as Shift4

    Staff->>DB: Select payment and enter refund amount + reason
    DB->>BE: POST refund request
    BE->>BE: Generate new refund invoiceId, unique per refund attempt
    BE->>BE: Build refund request with token, invoice ID, etc.


    BE->>S4: POST /transactions/refund
    alt Approved
        S4-->>BE: responseCode = APPROVED ('A'/'C')
        BE->>BE: Payment = REFUNDED
        BE-->>DB: 200 OK
        DB-->>Staff: Refund successful
    else Declined or Error
        S4-->>BE: Non-approval or HTTP error
        BE->>BE: Payment = REFUND_FAILED, refund_failure_reason logged
        BE-->>DB: Error
        DB-->>Staff: Refund failed with reason shown
    end

    Note over BE,S4: On error, retry once.
```

---

## 5. Communication failure / GetInvoice flow (common to Sale & Refund)

Implements the flow from
<https://docs.shift4.com/guides/response-handling/timeouts-and-communications-failures>.

Code reference:
- `@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/shift4/shift4Service.ts:214-381` – `executeTransactionWithFailover` / `handleCommunicationFailure`

```mermaid
flowchart TD
    A["POST /transactions/sale with 65s timeout"] --> B{"HTTP response?"}
    B -- "200 OK" --> C{"Comm error code in result error?"}
    C -- "No" --> OK["Return response to caller"]
    C -- "Yes" --> L["Wait 3s"]
    B -- "504" --> L
    B -- "Timeout or no response" --> L
    B -- "400" --> D{"Comm error code?"}
    D -- "Yes" --> L
    D -- "No" --> E["Throw error 400"]

    L --> GI["GET /transactions/invoice with Invoice header = original invoiceId"]
    GI --> GR{"Result"}
    GR -- "Invoice Not Found" --> NF["Throw Error."]
    GR -- "Found with responseCode" --> FOUND["Return as if sale/refund result. Caller checks responseCode."]
    GR -- "504 or timeout on GetInvoice" --> RT{"Already retried?"}
    RT -- "No" --> L
    RT -- "Yes" --> CE["Throw Error."]
```

---

## 6. Data & credential model summary

Per-hotel Shift4 configuration lives in `config.HOTEL_SHIFT4_CONFIG[hotelId]`:
- `authToken` – used only to mint an `accessToken` via
  `POST /credentials/accesstoken`
  (`@/Users/Hashrin/Projects/Dextr/daisy-voice-agent-svc/websocket-server/src/services/shift4/shift4Service.ts:425-477`).
- `accessToken` – sent as the `AccessToken` header on every
  Transactions API call.

Global Shift4 configuration:
- `SHIFT4_BASE_URL`, `SHIFT4_ACCESS_URL` (i4Go URL used for pre-auth),
  `SHIFT4_CLIENT_GUID`,
  `SHIFT4_INTERFACE_NAME`, `SHIFT4_INTERFACE_VERSION`, `SHIFT4_COMPANY_NAME`,
  `SHIFT4_GLOBAL_TIMER_MS`, `SHIFT4_INVOICE_LOOKUP_DELAY_MS`.

Card-on-file data stored on the Dextr `customers` row after the first
successful sale (used for all delayed charges and refunds):
- `card_metadata.token` (Shift4 `i4go_uniqueid`, GTV token)
- `card_metadata.expiration_month` / `expiration_year`
- `card_metadata.transaction_id` (`cardOnFile.transactionId` from the
  approved sale response)
- `card_metadata.threeDSecure` (3DS result from the token submission)

Invoice IDs:
- One unique `invoiceId` is generated by Dextr per payment and is reused
  as both the Shift4 pre-auth `invoice` and the sale `transaction.invoice`.
- Refunds generate a separate `refundInvoiceId` per attempt; the original
  sale invoice is passed as `transaction.originalInvoice`.
