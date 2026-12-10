# Tool Schemas
Complete tool definitions
Exact exported configurations captured on December 5, 2026. JSON values and field names are preserved; credential values are replaced with [REDACTED — configured credential]. The Tools tab explains each tool and its intended use in the system prompt. These JSON definitions include current versions and all fields exposed by Vapi, including fields that are empty or omitted from the readable summary.
getReservationStatus_prod
{
 "id": "035f8bfe-5c7a-4bc5-8d24-0cad7030e6ca",
 "createdAt": "2025-11-11T09:22:28.086Z",
 "updatedAt": "2026-10-01T12:00:39.354Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "Gets the reservation and payment statuses after the customer says they have paid"
 },
 "messages": [
 {
 "type": "request-start",
 "content": "Please hold on while I check the payment status.",
 "blocking": false
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "getReservationStatus_prod",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation/status",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "booking_id",
 "caller_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "",
 "type": "string",
 "default": "GET"
 },
 "booking_id": {
 "description": "The Booking ID of the reservation",
 "type": "string",
 "default": ""
 },
 "session_type": {
 "description": "",
 "type": "string",
 "default": "CALL"
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "default": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v4"
}
checkMultiRoomAvailability_prod_lite
{
 "id": "b51c3e18-5f3d-4d59-89e6-460ed4f8ab2b",
 "createdAt": "2025-10-13T15:46:07.596Z",
 "updatedAt": "2026-11-25T04:49:26.940Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "This tool needs to be called when checking for availability of multiple rooms"
 },
 "messages": [
 {
 "type": "request-start",
 "content": "Please hold on while I check the availability.",
 "blocking": true
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "checkMultiRoomAvailability_prod_lite",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/multi-availability-lite",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "end_date",
 "start_date",
 "caller_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "",
 "type": "string",
 "default": "GET"
 },
 "end_date": {
 "description": "The checkout date of the stay to check for availability",
 "type": "string",
 "default": ""
 },
 "start_date": {
 "description": "The checkin date of the stay to check for availability",
 "type": "string",
 "default": ""
 },
 "booking_link": {
 "description": "",
 "type": "string",
 "default": "false"
 },
 "session_type": {
 "description": "",
 "type": "string",
 "default": "CALL"
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "default": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 }
 }
 },
 "timeoutSeconds": 30,
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v5"
}
createMultiRoomReservation_prod
{
 "id": "7395da4b-6438-4975-bcd7-014939b3bdcb",
 "createdAt": "2025-07-31T13:07:52.429Z",
 "updatedAt": "2026-10-01T11:52:30.302Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "createMultiRoomReservation: Creates a pending reservation record for multiple room bookings."
 },
 "messages": [
 {
 "type": "request-start",
 "blocking": false
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "createMultiRoomReservation_prod",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/multi-reservation",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "check_in",
 "check_out",
 "unit_group_ids",
 "caller_phone_number",
 "customer_phone_number",
 "people_per_unit_group",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "It takes the default value: \"POST\"",
 "type": "string",
 "default": "POST"
 },
 "check_in": {
 "description": "The checkin date of the reservation in the format YYYY-MM-DD",
 "type": "string",
 "default": ""
 },
 "check_out": {
 "description": "The checkout date of the reservation in the format YYYY-MM-DD",
 "type": "string",
 "default": ""
 },
 "session_type": {
 "description": "Type of reservation. Always set it to CALL",
 "type": "string",
 "default": "CALL"
 },
 "unit_group_ids": {
 "description": "The unit_group_ids of the available reservation. If the same room is to be reserved n times, then the unit group id should occur n times in the array.",
 "type": "array",
 "items": {
 "type": "number"
 },
 "default": ""
 },
 "caller_phone_number": {
 "description": "The full phone number of the caller",
 "type": "string",
 "default": ""
 },
 "customer_phone_number": {
 "description": "The phone number the customer provides and confirms. If not provided, use caller_phone_number.",
 "type": "string",
 "default": ""
 },
 "people_per_unit_group": {
 "description": "Number of adults, children and pets in each unit group. The format should be {<unit_group_id>: [{num_adults: <num_adults>, num_children: <num_children>, num_pets: <num_pets>}]}. If the same room is selected n times by the customer, then its num_adults, num_children and num_pets should occur n times.",
 "type": "object",
 "required": [],
 "properties": {},
 "default": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v4"
}
updateReservation_prod
{
 "id": "661f8f77-94af-485a-b7a1-f36ffb1bed2d",
 "createdAt": "2025-07-03T11:26:16.626Z",
 "updatedAt": "2026-10-06T08:30:45.012Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "updateReservation: This tool needs to be called when an existing reservation needs to be modified",
 "parameters": {
 "type": "object",
 "properties": {},
 "required": []
 }
 },
 "messages": [
 {
 "type": "request-start",
 "blocking": false
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "async": false,
 "name": "updateReservation_prod",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "check_in",
 "check_out",
 "booking_id",
 "caller_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "Always use the default value",
 "type": "string",
 "default": "UPDATE"
 },
 "check_in": {
 "description": "The revised checkin date the user wants to modify",
 "type": "string",
 "value": ""
 },
 "check_out": {
 "description": "The revised checkout date the user wants to modify",
 "type": "string",
 "value": ""
 },
 "booking_id": {
 "description": "The Reservation ID of the existing booking",
 "type": "string",
 "value": ""
 },
 "room_changed": {
 "description": "Indicates whether the use has selected a new room while updating the reservation.",
 "type": "boolean",
 "default": "false"
 },
 "session_type": {
 "description": "",
 "type": "string",
 "default": "CALL"
 },
 "new_rate_code": {
 "description": "Code of the new rate the user has selected while updating the reservation. This can only be set if a new room has been selected.",
 "type": "string",
 "default": ""
 },
 "new_room_type_id": {
 "description": "ID of the new room the user has selected while updating the reservation.",
 "type": "number",
 "default": ""
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "value": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 },
 "customer_special_request": {
 "description": "Any special request the guest mentions related to their reservation (e.g., rooms next to each other, room with a view, extra pillows, early check-in preference, ground floor room, etc.",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v5"
}
takeMessage_prod
{
 "id": "b00f8e86-0233-42fe-b0de-9fdcd7c9fa5f",
 "createdAt": "2025-07-03T11:20:13.659Z",
 "updatedAt": "2026-10-01T12:07:35.229Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "takeMessage: This tool needs to be called when an escalation needs to be created, or a note needs to be taken to inform the management",
 "parameters": {
 "type": "object",
 "properties": {},
 "required": []
 }
 },
 "messages": [
 {
 "type": "request-start",
 "content": "Please hold on while I forward the message to the manager.",
 "blocking": true
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "takeMessage_prod",
 "url": "https://daisy-voice-svc.dextr.ai/escalations",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "message",
 "caller_phone_number",
 "full_name"
 ],
 "properties": {
 "message": {
 "description": "The message that the user wants to convey ",
 "type": "string",
 "value": ""
 },
 "full_name": {
 "description": "Full name of the customer",
 "type": "string",
 "default": ""
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "parameters": [
 {
 "key": "assistant_phone_number",
 "value": "{{phoneNumber.number}}"
 },
 {
 "key": "notification_types",
 "value": "telegram"
 },
 {
 "key": "session_type",
 "value": "CALL"
 }
 ],
 "latestVersion": "v4"
}
cancelReservation_prod
{
 "id": "6a8a4597-6ca2-4952-bab2-92b03c09eb13",
 "createdAt": "2025-07-03T11:18:31.272Z",
 "updatedAt": "2026-09-30T18:51:34.187Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "cancelReservation: This tool needs to be called when an existing reservation needs to be cancelled",
 "parameters": {
 "type": "object",
 "properties": {},
 "required": []
 }
 },
 "messages": [
 {
 "type": "request-start",
 "content": "Please hold on while I cancel the reservation.",
 "blocking": true
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "cancelReservation_prod",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "booking_id",
 "caller_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "CANCEL",
 "type": "string",
 "value": ""
 },
 "reason": {
 "description": "Reason for cancellation",
 "type": "string",
 "default": ""
 },
 "booking_id": {
 "description": "The Booking ID of the reservation",
 "type": "string",
 "value": ""
 },
 "session_type": {
 "description": "",
 "type": "string",
 "default": "CALL"
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "value": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v4"
}
getReservation_prod
{
 "id": "afa8b23f-9bd8-4ae1-bd33-b766d5de7061",
 "createdAt": "2025-07-03T11:16:33.631Z",
 "updatedAt": "2026-10-01T12:00:08.741Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "getReservation: This tool needs to be called when details about existing reservation needs to be fetched",
 "parameters": {
 "type": "object",
 "properties": {},
 "required": []
 }
 },
 "messages": [
 {
 "type": "request-start",
 "content": "Please hold on while I fetch the reservation.",
 "blocking": true
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "getReservation_prod",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "booking_id",
 "caller_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "",
 "type": "string",
 "value": "GET"
 },
 "booking_id": {
 "description": "The Booking ID of the reservation",
 "type": "string",
 "value": ""
 },
 "session_type": {
 "description": "",
 "type": "string",
 "default": "CALL"
 },
 "caller_phone_number": {
 "description": "The full phone number of the user. This is the number from which the user is calling.",
 "type": "string",
 "value": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 },
 "last_digits_phone_number": {
 "description": "The last 4 digits of the phone number the user provided. It may or may not be similar to the caller_phone_number.",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v4"
}
checkAvailability_prod_lite
{
 "id": "2a3162e6-7439-480f-8e8d-29e0e1cd5b0f",
 "createdAt": "2025-10-13T15:48:03.972Z",
 "updatedAt": "2026-12-01T12:09:40.756Z",
 "type": "apiRequest",
 "function": {
 "name": "checkAvailability_prod_lite",
 "description": "checkAvailability: This tool needs to be called when checking for availability"
 },
 "messages": [
 {
 "type": "request-start",
 "content": "Please hold on while I check the availability.",
 "blocking": true
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "checkAvailability_prod_lite",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/availability-lite",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "end_date",
 "num_adults",
 "start_date",
 "num_children",
 "caller_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "",
 "type": "string",
 "default": "GET"
 },
 "end_date": {
 "description": "The checkout date of the stay to check for availability",
 "type": "string",
 "default": ""
 },
 "num_pets": {
 "description": "Number of pets in each room",
 "type": "number",
 "default": "0"
 },
 "booking_id": {
 "description": "Booking ID of the existing reservation if this is a request to modify the booking. Mandatory in case of modification requests.",
 "type": "string",
 "default": ""
 },
 "num_adults": {
 "description": "The number of adults in the trip",
 "type": "number",
 "default": ""
 },
 "start_date": {
 "description": "The checkin date of the stay to check for availability",
 "type": "string",
 "default": ""
 },
 "booking_link": {
 "description": "",
 "type": "boolean",
 "default": "false"
 },
 "num_children": {
 "description": "The number of children or infants in the trip",
 "type": "number",
 "default": ""
 },
 "room_changed": {
 "description": "Indicates if the user wants to modify their booking with a new room",
 "type": "boolean",
 "default": "false"
 },
 "session_type": {
 "description": "",
 "type": "string",
 "default": "CALL"
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "default": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 }
 }
 },
 "timeoutSeconds": 30,
 "description": "checkAvailability: This tool needs to be called when checking for availability",
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v6"
}
createReservation_prod
{
 "id": "9ea2cc44-caaf-4633-9d3c-517282d1b01c",
 "createdAt": "2025-07-03T11:02:09.501Z",
 "updatedAt": "2026-11-25T14:49:42.384Z",
 "type": "apiRequest",
 "function": {
 "name": "createReservation_prod",
 "description": "createReservation: Creates a pending reservation record for a single room booking.",
 "parameters": {
 "type": "object",
 "properties": {},
 "required": []
 }
 },
 "messages": [
 {
 "type": "request-start",
 "blocking": false
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "createReservation_prod",
 "url": "https://daisy-voice-svc.dextr.ai/daisy/reservation",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 },
 "Content-Type": {
 "type": "string",
 "value": "application/json"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "action",
 "check_in",
 "check_out",
 "num_adults",
 "unit_group_id",
 "caller_phone_number",
 "customer_phone_number",
 "session_type",
 "assistant_phone_number"
 ],
 "properties": {
 "action": {
 "description": "It takes the default value: \"POST\"",
 "type": "string",
 "value": "POST"
 },
 "check_in": {
 "description": "The checkin date of the reservation in the format YYYY-MM-DD",
 "type": "string",
 "value": ""
 },
 "num_pets": {
 "description": "Number of pets in each room",
 "type": "number",
 "default": "0"
 },
 "check_out": {
 "description": "The checkout date of the reservation in the format YYYY-MM-DD",
 "type": "string",
 "value": ""
 },
 "num_adults": {
 "description": "The number of adults in the trip",
 "type": "number",
 "value": ""
 },
 "num_children": {
 "description": "The number of children in the trip",
 "type": "number",
 "value": "0"
 },
 "session_type": {
 "description": "Type of reservation. Always set it to CALL.",
 "type": "string",
 "default": "CALL"
 },
 "unit_group_id": {
 "description": "The unit_group_id of the available reservation.",
 "type": "number",
 "default": ""
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "value": ""
 },
 "customer_phone_number": {
 "description": "The phone number the customer provides and confirms. If not provided, use caller_phone_number.",
 "type": "string",
 "value": ""
 },
 "assistant_phone_number": {
 "description": "Phone number of the AI assistant. Always {{phoneNumber.number}}",
 "type": "string",
 "default": ""
 }
 }
 },
 "description": "createReservation: Creates a pending reservation record for a single room booking.",
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v5"
}
getTheHarrisonAlfredCustomer_prod
{
 "id": "14facee0-8e5e-4a66-bc55-26e993f05d36",
 "createdAt": "2026-05-14T08:35:41.256Z",
 "updatedAt": "2026-10-01T12:02:29.405Z",
 "type": "apiRequest",
 "function": {
 "name": "api_request_tool",
 "description": "This tool fetches the reservation details of a guest."
 },
 "messages": [
 {
 "type": "request-start",
 "blocking": false
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "async": false,
 "name": "getTheHarrisonAlfredCustomer_prod",
 "url": "https://daisy-voice-svc.dextr.ai/alfred/reservation-details",
 "method": "POST",
 "headers": {
 "type": "object",
 "properties": {
 "x-api-key": {
 "type": "string",
 "value": "[REDACTED — configured credential]"
 }
 }
 },
 "body": {
 "type": "object",
 "required": [
 "tenant_id",
 "business_id",
 "caller_phone_number"
 ],
 "properties": {
 "last_name": {
 "description": "The last name of the guest",
 "type": "string",
 "default": ""
 },
 "tenant_id": {
 "description": "Use the default value",
 "type": "string",
 "default": "prop_2a177422-d15c-4d5e-bac2-9d72e89dd3d2"
 },
 "business_id": {
 "description": "",
 "type": "string",
 "default": "2258"
 },
 "checkout_date": {
 "description": "The guests checkout date in the format YYYY-MM-DD. Eg: 2026-05-07",
 "type": "string",
 "default": ""
 },
 "caller_phone_number": {
 "description": "The full phone number of the user",
 "type": "string",
 "default": ""
 },
 "external_partner_id": {
 "description": "The reservation number in the RexNexus confirmation email.",
 "type": "string",
 "default": ""
 }
 }
 },
 "variableExtractionPlan": {
 "schema": {
 "type": "object",
 "required": [],
 "properties": {}
 }
 },
 "latestVersion": "v4"
}
new_transferEscalationToManager
{
 "id": "6cf0a3d7-8f6e-4aa8-8e6c-c5c8b0755efa",
 "createdAt": "2026-05-08T10:44:28.943Z",
 "updatedAt": "2026-10-20T09:16:00.153Z",
 "type": "transferCall",
 "function": {
 "name": "new_transferEscalationToManager",
 "description": "transferEscalationToManager: Transfers the call to the manager if the user wants to talk directly to the manager"
 },
 "messages": [
 {
 "type": "request-start",
 "blocking": false
 }
 ],
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "destinations": [],
 "latestVersion": "v4"
}
