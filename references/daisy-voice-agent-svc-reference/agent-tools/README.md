# Agent tools

Endpoints in Daisy that **any** agent can call: Daisy voice (Vapi), Danny text (DeepAgent) or Alfred.
They don't need a hotel phone number or a call session. Everything they need comes in the request body.
Each caller authenticates with its `x-api-key`, the same way it already calls Daisy.

| Tool | Endpoint | What it answers |
|------|----------|-----------------|
| [Date check](date-check/README.md) | `POST /agent-tools/date-check` | Can a guest book this date (and time)? Answered from the property's Google Sheet. |
| [Availability sheet](availability-sheet/README.md) | `POST /api/agent-tools/availability-sheet/{read,write,date-check}` | Read and edit one hotel's availability sheet (Doss). Core JWT, not `x-api-key`; only the hotel's own saved sheet. |

Code: `websocket-server/src/{router/agentToolsRouter.ts, controller/agentToolsController.ts, services/agentTools/}`.
