# Tools
Tool overview


Tool
 Type / version
 Purpose
 HTTP endpoint or transfer configuration
 getReservationStatus_prod
 apiRequest / v4
 Checks reservation and payment status after the guest says payment is complete. The prompt uses booking_id to verify success before confirming the booking.
 POST https://daisy-voice-svc.dextr.ai/daisy/reservation/status
 checkMultiRoomAvailability_prod_lite
 apiRequest / v5
 Checks availability for multiple rooms for the requested dates. The prompt expects available_date_ranges_next_30_days_from_checkin for alternative dates in the next 30 days.
 POST https://daisy-voice-svc.dextr.ai/daisy/multi-availability-lite
 createMultiRoomReservation_prod
 apiRequest / v4
 Creates a pending, unpaid reservation for multiple rooms. The prompt collects adults per room, respects each room’s capacity, and waits for payment before describing the booking as confirmed.
 POST https://daisy-voice-svc.dextr.ai/daisy/multi-reservation
 updateReservation_prod
 apiRequest / v5
 Modifies an existing reservation. The prompt handles revised dates or guest counts, escalates a “No groups are available” error to the manager, and says remaining payment is collected at check-in. The actual schema includes date, room/rate and special-request fields, but no explicit guest-count field.
 POST https://daisy-voice-svc.dextr.ai/daisy/reservation
 takeMessage_prod
 apiRequest / v4
 Creates an escalation or message for management after the caller agrees. The prompt uses it for manager requests, failed lookups or changes, booking exceptions, events, receipts, early check-in/late checkout, persistent payment-link problems and gift-card assistance outside transfer hours.
 POST https://daisy-voice-svc.dextr.ai/escalations
 cancelReservation_prod
 apiRequest / v4
 Cancels an existing reservation using booking_id, after the prompt’s cancellation-policy explanation. The optional reason field records the cancellation reason.
 POST https://daisy-voice-svc.dextr.ai/daisy/reservation
 getReservation_prod
 apiRequest / v4
 Fetches an existing reservation using the calling number, another number’s last four digits, or a reservation ID. The prompt confirms alternate-number digits or reservation IDs before lookup. It is also used before cancellations and modifications.
 POST https://daisy-voice-svc.dextr.ai/daisy/reservation
 checkAvailability_prod_lite
 apiRequest / v6
 Checks single-room availability, guest counts and rates for requested dates. The prompt uses the returned availability and room information to recommend suitable choices, and expects available_date_ranges_next_30_days_from_checkin for alternative dates.
 POST https://daisy-voice-svc.dextr.ai/daisy/availability-lite
 createReservation_prod
 apiRequest / v5
 Creates a pending, unpaid single-room reservation. According to the prompt, completion starts the secure SMS payment-link flow; the assistant must not call the booking confirmed until payment is verified.
 POST https://daisy-voice-svc.dextr.ai/daisy/reservation
 getTheHarrisonAlfredCustomer_prod
 apiRequest / v4
 Fetches guest reservation details through the Alfred endpoint. The prompt uses this path for hotel-staff or online-platform bookings such as Booking.com and Expedia, using last name and checkout date after confirmation. A returned phone number of 5555566666 is the prompt’s cancellation indicator.
 POST https://daisy-voice-svc.dextr.ai/alfred/reservation-details
 new_transferEscalationToManager
 transferCall / v4
 Transfers the call to a manager. Although the tool description is general, the assistant prompt permits direct transfer only for gift-card assistance during the stated manager hours; otherwise it takes a message.
 No static destination; destinations = []
 Attached tools and version behavior
The Harrison (Prod) attaches 11 tools: 10 API-request tools and one call-transfer tool. Each assignment is set to Latest, so tool definitions can update independently of assistant version v5. The versions below are the versions observed on December 5, 2026. The prompt also references defaultQueryTool for the attached knowledge base; it is not one of the 11 model.toolIds entries.
Source: https://dashboard.vapi.ai/assistants/d44ea63f-a838-42ea-9767-313fb02a1608?searchTerm=harr
The Tool_Schemas tab contains the complete exported JSON for every attached tool, including IDs, timestamps, schema values and messages. Credential values are redacted.
Shared API configuration
Every API-request tool uses HTTP POST to daisy-voice-svc.dextr.ai. All 10 declare an x-api-key header whose value is redacted here. Nine explicitly declare Content-Type: application/json; the Alfred reservation-details tool does not include that header in its export. The action field, where present, is a separate body instruction such as GET, POST, UPDATE or CANCEL; it does not change the HTTP method.
Every API-request tool has variableExtractionPlan.schema = {"type":"object","required":[],"properties":{}}; no named response variables are declared. No response payload schema or aliases are present in these exported definitions.
Only the two availability tools explicitly set timeoutSeconds to 30. An omitted timeout or async property is recorded as omitted; no platform default is assumed. Source defaults and values retain their original JSON types, including empty strings and strings such as "false" or "0" on boolean/number properties.
The schemas describe assistant_phone_number as {{phoneNumber.number}}. The system prompt separately states +16095070161. These tool definitions do not establish a database, programming language or backend framework. The separately inspected phone-number configuration identifies Twilio as the telephony provider; see Phone_Integration.
getReservationStatus_prod
Checks reservation and payment status after the guest says payment is complete. The prompt uses booking_id to verify success before confirming the booking.
Source: https://dashboard.vapi.ai/tools/035f8bfe-5c7a-4bc5-8d24-0cad7030e6ca
Tool ID: 035f8bfe-5c7a-4bc5-8d24-0cad7030e6ca
Version: v4; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: Gets the reservation and payment statuses after the customer says they have paid
Created: 2025-11-11T09:22:28.086Z; updated: 2026-10-01T12:00:39.354Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/daisy/reservation/status
timeoutSeconds: not present in export. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: not present in export.
Execution message: type=request-start; blocking=false; content="Please hold on while I check the payment status.".
Body schema type: object. Required fields: action, booking_id, caller_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; default: "GET"; description: "".
booking_id — type: string; required: true; default: ""; description: "The Booking ID of the reservation".
session_type — type: string; required: true; default: "CALL"; description: "".
caller_phone_number — type: string; required: true; default: ""; description: "The full phone number of the user".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: All five body fields are required in the schema. The API call itself uses HTTP POST; the action field defaults to the string "GET".
checkMultiRoomAvailability_prod_lite
Checks availability for multiple rooms for the requested dates. The prompt expects available_date_ranges_next_30_days_from_checkin for alternative dates in the next 30 days.
Source: https://dashboard.vapi.ai/tools/b51c3e18-5f3d-4d59-89e6-460ed4f8ab2b
Tool ID: b51c3e18-5f3d-4d59-89e6-460ed4f8ab2b
Version: v5; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: This tool needs to be called when checking for availability of multiple rooms
Created: 2025-10-13T15:46:07.596Z; updated: 2026-11-25T04:49:26.940Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/daisy/multi-availability-lite
timeoutSeconds: 30. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: not present in export.
Execution message: type=request-start; blocking=true; content="Please hold on while I check the availability.".
Body schema type: object. Required fields: action, end_date, start_date, caller_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; default: "GET"; description: "".
end_date — type: string; required: true; default: ""; description: "The checkout date of the stay to check for availability".
start_date — type: string; required: true; default: ""; description: "The checkin date of the stay to check for availability".
booking_link — type: string; required: false; default: "false"; description: "".
session_type — type: string; required: true; default: "CALL"; description: "".
caller_phone_number — type: string; required: true; default: ""; description: "The full phone number of the user".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: booking_link is declared as a string with the default string "false". This tool does not have explicit room-count or guest-count properties in its exported body schema.
createMultiRoomReservation_prod
Creates a pending, unpaid reservation for multiple rooms. The prompt collects adults per room, respects each room’s capacity, and waits for payment before describing the booking as confirmed.
Source: https://dashboard.vapi.ai/tools/7395da4b-6438-4975-bcd7-014939b3bdcb
Tool ID: 7395da4b-6438-4975-bcd7-014939b3bdcb
Version: v4; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: createMultiRoomReservation: Creates a pending reservation record for multiple room bookings.
Created: 2025-07-31T13:07:52.429Z; updated: 2026-10-01T11:52:30.302Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/daisy/multi-reservation
timeoutSeconds: not present in export. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: not present in export.
Execution message: type=request-start; blocking=false; content=not present.
Body schema type: object. Required fields: action, check_in, check_out, unit_group_ids, caller_phone_number, customer_phone_number, people_per_unit_group, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; default: "POST"; description: "It takes the default value: \"POST\"".
check_in — type: string; required: true; default: ""; description: "The checkin date of the reservation in the format YYYY-MM-DD".
check_out — type: string; required: true; default: ""; description: "The checkout date of the reservation in the format YYYY-MM-DD".
session_type — type: string; required: true; default: "CALL"; description: "Type of reservation. Always set it to CALL".
unit_group_ids — type: array; required: true; default: ""; items: {"type": "number"}; description: "The unit_group_ids of the available reservation. If the same room is to be reserved n times, then the unit group id should occur n times in the array.".
caller_phone_number — type: string; required: true; default: ""; description: "The full phone number of the caller".
customer_phone_number — type: string; required: true; default: ""; description: "The phone number the customer provides and confirms. If not provided, use caller_phone_number.".
people_per_unit_group — type: object; required: true; default: ""; nested required: []; nested properties: {}; description: "Number of adults, children and pets in each unit group. The format should be {<unit_group_id>: [{num_adults: <num_adults>, num_children: <num_children>, num_pets: <num_pets>}]}. If the same room is selected n times by the customer, then its num_adults, num_children and num_pets should occur n times.".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: unit_group_ids is an array of numbers. Repeated room bookings repeat the same ID. people_per_unit_group is an object whose description specifies a map from unit_group_id to an array of adult/child/pet counts; the nested object schema itself has no declared properties. The array and object properties both have an empty-string default in the export.
updateReservation_prod
Modifies an existing reservation. The prompt handles revised dates or guest counts, escalates a “No groups are available” error to the manager, and says remaining payment is collected at check-in. The actual schema includes date, room/rate and special-request fields, but no explicit guest-count field.
Source: https://dashboard.vapi.ai/tools/661f8f77-94af-485a-b7a1-f36ffb1bed2d
Tool ID: 661f8f77-94af-485a-b7a1-f36ffb1bed2d
Version: v5; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: updateReservation: This tool needs to be called when an existing reservation needs to be modified
Created: 2025-07-03T11:26:16.626Z; updated: 2026-10-06T08:30:45.012Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/daisy/reservation
timeoutSeconds: not present in export. async: false.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: {"type": "object", "properties": {}, "required": []}
Execution message: type=request-start; blocking=false; content=not present.
Body schema type: object. Required fields: action, check_in, check_out, booking_id, caller_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; default: "UPDATE"; description: "Always use the default value".
check_in — type: string; required: true; value: ""; description: "The revised checkin date the user wants to modify".
check_out — type: string; required: true; value: ""; description: "The revised checkout date the user wants to modify".
booking_id — type: string; required: true; value: ""; description: "The Reservation ID of the existing booking".
room_changed — type: boolean; required: false; default: "false"; description: "Indicates whether the use has selected a new room while updating the reservation.".
session_type — type: string; required: true; default: "CALL"; description: "".
new_rate_code — type: string; required: false; default: ""; description: "Code of the new rate the user has selected while updating the reservation. This can only be set if a new room has been selected.".
new_room_type_id — type: number; required: false; default: ""; description: "ID of the new room the user has selected while updating the reservation.".
caller_phone_number — type: string; required: true; value: ""; description: "The full phone number of the user".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
customer_special_request — type: string; required: false; default: ""; description: "Any special request the guest mentions related to their reservation (e.g., rooms next to each other, room with a view, extra pillows, early check-in preference, ground floor room, etc.".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: async is explicitly false. room_changed is typed boolean but its configured default is the string "false". new_room_type_id is typed number with an empty-string default. Date, booking ID and calling-number fields use value: "" rather than default: "". Preserve these distinctions when recreating the tool.
takeMessage_prod
Creates an escalation or message for management after the caller agrees. The prompt uses it for manager requests, failed lookups or changes, booking exceptions, events, receipts, early check-in/late checkout, persistent payment-link problems and gift-card assistance outside transfer hours.
Source: https://dashboard.vapi.ai/tools/b00f8e86-0233-42fe-b0de-9fdcd7c9fa5f
Tool ID: b00f8e86-0233-42fe-b0de-9fdcd7c9fa5f
Version: v4; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: takeMessage: This tool needs to be called when an escalation needs to be created, or a note needs to be taken to inform the management
Created: 2025-07-03T11:20:13.659Z; updated: 2026-10-01T12:07:35.229Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/escalations
timeoutSeconds: not present in export. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: {"type": "object", "properties": {}, "required": []}
Execution message: type=request-start; blocking=true; content="Please hold on while I forward the message to the manager.".
Body schema type: object. Required fields: message, caller_phone_number, full_name.
Body properties (exact descriptions and configured values):
message — type: string; required: true; value: ""; description: "The message that the user wants to convey ".
full_name — type: string; required: true; default: ""; description: "Full name of the customer".
caller_phone_number — type: string; required: true; default: ""; description: "The full phone number of the user".
Additional parameters: [{"key": "assistant_phone_number", "value": "{{phoneNumber.number}}"}, {"key": "notification_types", "value": "telegram"}, {"key": "session_type", "value": "CALL"}]
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
The additional notification_types parameter is "telegram". The source exposes this notification choice, but not a specific Telegram bot, chat, recipient or delivery implementation.
cancelReservation_prod
Cancels an existing reservation using booking_id, after the prompt’s cancellation-policy explanation. The optional reason field records the cancellation reason.
Source: https://dashboard.vapi.ai/tools/6a8a4597-6ca2-4952-bab2-92b03c09eb13
Tool ID: 6a8a4597-6ca2-4952-bab2-92b03c09eb13
Version: v4; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: cancelReservation: This tool needs to be called when an existing reservation needs to be cancelled
Created: 2025-07-03T11:18:31.272Z; updated: 2026-09-30T18:51:34.187Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/daisy/reservation
timeoutSeconds: not present in export. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: {"type": "object", "properties": {}, "required": []}
Execution message: type=request-start; blocking=true; content="Please hold on while I cancel the reservation.".
Body schema type: object. Required fields: action, booking_id, caller_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; value: ""; description: "CANCEL".
reason — type: string; required: false; default: ""; description: "Reason for cancellation".
booking_id — type: string; required: true; value: ""; description: "The Booking ID of the reservation".
session_type — type: string; required: true; default: "CALL"; description: "".
caller_phone_number — type: string; required: true; value: ""; description: "The full phone number of the user".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: action has description "CANCEL" and value: ""; it does not have a configured default or value of "CANCEL". The HTTP method remains POST.
getReservation_prod
Fetches an existing reservation using the calling number, another number’s last four digits, or a reservation ID. The prompt confirms alternate-number digits or reservation IDs before lookup. It is also used before cancellations and modifications.
Source: https://dashboard.vapi.ai/tools/afa8b23f-9bd8-4ae1-bd33-b766d5de7061
Tool ID: afa8b23f-9bd8-4ae1-bd33-b766d5de7061
Version: v4; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: getReservation: This tool needs to be called when details about existing reservation needs to be fetched
Created: 2025-07-03T11:16:33.631Z; updated: 2026-10-01T12:00:08.741Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/daisy/reservation
timeoutSeconds: not present in export. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: {"type": "object", "properties": {}, "required": []}
Execution message: type=request-start; blocking=true; content="Please hold on while I fetch the reservation.".
Body schema type: object. Required fields: action, booking_id, caller_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; value: "GET"; description: "".
booking_id — type: string; required: true; value: ""; description: "The Booking ID of the reservation".
session_type — type: string; required: true; default: "CALL"; description: "".
caller_phone_number — type: string; required: true; value: ""; description: "The full phone number of the user. This is the number from which the user is calling.".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
last_digits_phone_number — type: string; required: false; default: ""; description: "The last 4 digits of the phone number the user provided. It may or may not be similar to the caller_phone_number.".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: booking_id is marked required even though the prompt permits phone-based lookup. last_digits_phone_number is optional. action is configured with value: "GET" rather than a default.
checkAvailability_prod_lite
Checks single-room availability, guest counts and rates for requested dates. The prompt uses the returned availability and room information to recommend suitable choices, and expects available_date_ranges_next_30_days_from_checkin for alternative dates.
Source: https://dashboard.vapi.ai/tools/2a3162e6-7439-480f-8e8d-29e0e1cd5b0f
Tool ID: 2a3162e6-7439-480f-8e8d-29e0e1cd5b0f
Version: v6; assignment: Latest; type: apiRequest.
Internal function.name: checkAvailability_prod_lite
Configured description: checkAvailability: This tool needs to be called when checking for availability
Created: 2025-10-13T15:48:03.972Z; updated: 2026-12-01T12:09:40.756Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Top-level description: checkAvailability: This tool needs to be called when checking for availability
Request: POST https://daisy-voice-svc.dextr.ai/daisy/availability-lite
timeoutSeconds: 30. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: not present in export.
Execution message: type=request-start; blocking=true; content="Please hold on while I check the availability.".
Body schema type: object. Required fields: action, end_date, num_adults, start_date, num_children, caller_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; default: "GET"; description: "".
end_date — type: string; required: true; default: ""; description: "The checkout date of the stay to check for availability".
num_pets — type: number; required: false; default: "0"; description: "Number of pets in each room".
booking_id — type: string; required: false; default: ""; description: "Booking ID of the existing reservation if this is a request to modify the booking. Mandatory in case of modification requests.".
num_adults — type: number; required: true; default: ""; description: "The number of adults in the trip".
start_date — type: string; required: true; default: ""; description: "The checkin date of the stay to check for availability".
booking_link — type: boolean; required: false; default: "false"; description: "".
num_children — type: number; required: true; default: ""; description: "The number of children or infants in the trip".
room_changed — type: boolean; required: false; default: "false"; description: "Indicates if the user wants to modify their booking with a new room".
session_type — type: string; required: true; default: "CALL"; description: "".
caller_phone_number — type: string; required: true; default: ""; description: "The full phone number of the user".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: booking_id is not in the schema’s required list, but its description says it is mandatory for modification requests. booking_link and room_changed are boolean properties with string defaults "false"; num_pets is a number property with string default "0".
createReservation_prod
Creates a pending, unpaid single-room reservation. According to the prompt, completion starts the secure SMS payment-link flow; the assistant must not call the booking confirmed until payment is verified.
Source: https://dashboard.vapi.ai/tools/9ea2cc44-caaf-4633-9d3c-517282d1b01c
Tool ID: 9ea2cc44-caaf-4633-9d3c-517282d1b01c
Version: v5; assignment: Latest; type: apiRequest.
Internal function.name: createReservation_prod
Configured description: createReservation: Creates a pending reservation record for a single room booking.
Created: 2025-07-03T11:02:09.501Z; updated: 2026-11-25T14:49:42.384Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Top-level description: createReservation: Creates a pending reservation record for a single room booking.
Request: POST https://daisy-voice-svc.dextr.ai/daisy/reservation
timeoutSeconds: not present in export. async: not present in export.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}, "Content-Type": {"type": "string", "value": "application/json"}}}
Internal function.parameters: {"type": "object", "properties": {}, "required": []}
Execution message: type=request-start; blocking=false; content=not present.
Body schema type: object. Required fields: action, check_in, check_out, num_adults, unit_group_id, caller_phone_number, customer_phone_number, session_type, assistant_phone_number.
Body properties (exact descriptions and configured values):
action — type: string; required: true; value: "POST"; description: "It takes the default value: \"POST\"".
check_in — type: string; required: true; value: ""; description: "The checkin date of the reservation in the format YYYY-MM-DD".
num_pets — type: number; required: false; default: "0"; description: "Number of pets in each room".
check_out — type: string; required: true; value: ""; description: "The checkout date of the reservation in the format YYYY-MM-DD".
num_adults — type: number; required: true; value: ""; description: "The number of adults in the trip".
num_children — type: number; required: false; value: "0"; description: "The number of children in the trip".
session_type — type: string; required: true; default: "CALL"; description: "Type of reservation. Always set it to CALL.".
unit_group_id — type: number; required: true; default: ""; description: "The unit_group_id of the available reservation.".
caller_phone_number — type: string; required: true; value: ""; description: "The full phone number of the user".
customer_phone_number — type: string; required: true; value: ""; description: "The phone number the customer provides and confirms. If not provided, use caller_phone_number.".
assistant_phone_number — type: string; required: true; default: ""; description: "Phone number of the AI assistant. Always {{phoneNumber.number}}".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: action is configured with value: "POST". num_children is numeric with value: "0", and num_pets is numeric with default: "0". The property descriptions retain the generic child/pet fields even though the Harrison prompt disallows children and pets.
getTheHarrisonAlfredCustomer_prod
Fetches guest reservation details through the Alfred endpoint. The prompt uses this path for hotel-staff or online-platform bookings such as Booking.com and Expedia, using last name and checkout date after confirmation. A returned phone number of 5555566666 is the prompt’s cancellation indicator.
Source: https://dashboard.vapi.ai/tools/14facee0-8e5e-4a66-bc55-26e993f05d36
Tool ID: 14facee0-8e5e-4a66-bc55-26e993f05d36
Version: v4; assignment: Latest; type: apiRequest.
Internal function.name: api_request_tool
Configured description: This tool fetches the reservation details of a guest.
Created: 2026-05-14T08:35:41.256Z; updated: 2026-10-01T12:02:29.405Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request: POST https://daisy-voice-svc.dextr.ai/alfred/reservation-details
timeoutSeconds: not present in export. async: false.
Header schema: {"type": "object", "properties": {"x-api-key": {"type": "string", "value": "[REDACTED — configured credential]"}}}
Internal function.parameters: not present in export.
Execution message: type=request-start; blocking=false; content=not present.
Body schema type: object. Required fields: tenant_id, business_id, caller_phone_number.
Body properties (exact descriptions and configured values):
last_name — type: string; required: false; default: ""; description: "The last name of the guest".
tenant_id — type: string; required: true; default: "prop_2a177422-d15c-4d5e-bac2-9d72e89dd3d2"; description: "Use the default value".
business_id — type: string; required: true; default: "2258"; description: "".
checkout_date — type: string; required: false; default: ""; description: "The guests checkout date in the format YYYY-MM-DD. Eg: 2026-05-07".
caller_phone_number — type: string; required: true; default: ""; description: "The full phone number of the user".
external_partner_id — type: string; required: false; default: ""; description: "The reservation number in the RexNexus confirmation email.".
variableExtractionPlan: {"schema": {"type": "object", "required": [], "properties": {}}}
Configuration notes: The exact attached name is getTheHarrisonAlfredCustomer_prod; the system prompt spells it getTheHarrsionAlfredCustomer_prod. last_name and checkout_date are optional in the schema despite the prompt requiring the assistant to collect them for this lookup. The external_partner_id description says “The reservation number in the RexNexus confirmation email.” This source spelling is retained. async is explicitly false. This tool’s header schema includes x-api-key but does not explicitly include Content-Type.
new_transferEscalationToManager
Transfers the call to a manager. Although the tool description is general, the assistant prompt permits direct transfer only for gift-card assistance during the stated manager hours; otherwise it takes a message.
Source: https://dashboard.vapi.ai/tools/6cf0a3d7-8f6e-4aa8-8e6c-c5c8b0755efa
Tool ID: 6cf0a3d7-8f6e-4aa8-8e6c-c5c8b0755efa
Version: v4; assignment: Latest; type: transferCall.
Internal function.name: new_transferEscalationToManager
Configured description: transferEscalationToManager: Transfers the call to the manager if the user wants to talk directly to the manager
Created: 2026-05-08T10:44:28.943Z; updated: 2026-10-20T09:16:00.153Z (UTC).
Organization ID: 7ae598b6-ee02-4c4a-9740-c4771e6eb6d4
Request endpoint and HTTP method: not present; this is a transferCall tool.
timeoutSeconds: not present in export. async: not present in export.
Internal function.parameters: not present in export.
Execution message: type=request-start; blocking=false; content=not present.
destinations: []
Configuration notes: destinations is an empty array. The assistant’s serverMessages includes transfer-destination-request and its webhook is https://daisy-voice-svc.dextr.ai/webhook/vapi/event. This is consistent with a possible dynamic destination flow, but that is an inference: no actual manager destination, carrier, warm-transfer configuration or routing response is exposed in this tool definition. Manager hours in the prompt are 7:00 AM–8:00 PM Eastern, except November 25, 2026 after 3:00 PM and all November 26, 2026. If transfer fails, the prompt falls back to taking a message.
defaultQueryTool — knowledge-base retrieval
The prompt explicitly calls defaultQueryTool for hotel knowledge. It asks the tool for room descriptions and matching available rooms to guest needs, amenities, policies, check-in/out details, late-arrival instructions, nearby activities/restaurants, and local reference points.
Assistant model.knowledgeBase.provider: "google". Attached file ID: b974123f-227b-46b2-a903-2f65fc86cda4.
This name is not a separately attached tool in model.toolIds, and no standalone custom-tool schema, HTTP endpoint, function parameters, or version for it is present in the assistant export. Consult the KB tab for the attached source content.
Source: https://dashboard.vapi.ai/assistants/d44ea63f-a838-42ea-9767-313fb02a1608?searchTerm=harr
