# Overview
The Harrison production voice agent
Configuration snapshot copied on December 5, 2026. Source: https://dashboard.vapi.ai/assistants/d44ea63f-a838-42ea-9767-313fb02a1608?searchTerm=harr
The assistant is The Harrison (Prod), and introduces itself as Danny. Its role is to answer hotel calls, explain hotel information, check availability, help create, retrieve, modify or cancel reservations, check payment status, and route manager requests according to its prompt.
Identity and version
{
 "id": "d44ea63f-a838-42ea-9767-313fb02a1608",
 "orgId": "7ae598b6-ee02-4c4a-9740-c4771e6eb6d4",
 "name": "The Harrison (Prod)",
 "createdAt": "2026-02-09T10:01:08.419Z",
 "updatedAt": "2026-11-24T10:39:58.808Z",
 "latestVersion": "v5"
}
The dashboard identifies v5 as the current version with 100% of traffic. The organization label in the dashboard is “sajid@dextr.ai's Org.” Timestamp values above are UTC as exported.
Document map
System_Prompt contains the full live system prompt. First_message contains the exact spoken greeting apart from trailing whitespace. KB is reserved for you to populate. Models_Voice_Stack identifies providers and settings for speech, conversation, telephony and post-call extraction. Tools provides a native overview table and detailed behavior for every attached tool. Tool_Schemas contains their complete sanitized JSON definitions. Call_Settings covers speech, interruptions, silence and idle messages. Analysis_Monitoring contains both analysis configurations, artifacts, monitoring, webhook events and compliance settings. Phone_Integration documents the Twilio number and its inbound routing, SMS and webhook settings.
Core operating behavior
Caller context: {{customer.number}}. Assistant phone number stated in the prompt: +16095070161. Hotel-local date and time use America/New_York. Today and future dates are allowed; strictly past dates are rejected. Dates without a year use next year when their month is earlier than the current month, otherwise the current year.
New reservations remain pending until payment succeeds. The reservation tool initiates the payment-link SMS, and the agent checks status after the caller reports payment. The prompt says confirmation emails are sent for reservations and changes made directly through Danny. It also specifies SMS reminders and automatic cancellation of unpaid reservations after 90 minutes.
Most manager requests are handled by taking a message. The prompt contains a narrow direct-transfer exception for gift-card help during manager hours; the full dated rules remain in System_Prompt. These are configured instructions, rather than independent verification of hotel policies or service behavior.
Configuration observations
There are 11 explicitly attached tools: 10 apiRequest tools and one transfer tool. Their version selection is Latest, so their definitions are dynamic rather than pinned in this assistant snapshot. The prompt also invokes defaultQueryTool for the attached knowledge base; it is not an extra entry in model.toolIds.
The prompt references getTheHarrsionAlfredCustomer_prod, while the attached tool is named getTheHarrisonAlfredCustomer_prod. The spelling mismatch is preserved here and in the source prompt; this export does not change the live agent.
The structured-data prompt asks intent to be an array, while its configured schema declares intent as a single string. Analysis_Monitoring includes both exact definitions.
Credential values are redacted. A field absent from exported JSON is not assumed to be disabled or set to a particular default. Dashboard-only values are identified separately.
Dashboard estimates
Estimated overall cost: approximately $0.13 per minute. Estimated total latency: approximately 1,500 ms. These are dashboard estimates, not measurements from a production call or a final bill.
