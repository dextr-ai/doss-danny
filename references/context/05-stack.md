# Stack

## Core choices

| Area | Choice |
| --- | --- |
| Agent framework | Mastra |
| Sandboxing | [E2B](https://mastra.ai/integrations/sandboxes/e2b), but everything runs locally at first |
| Database | Supabase |
| Ticketing | Jira, if needed |
| CRM | HubSpot, if needed |
| Prompting | Meta prompter |
| System models | Jev and Clairic |

DOSS should be **self-improving**.

## Writing and editing code with Mastra

- **Work directly on your code**: [Mastra Code](https://code.mastra.ai/) can read, search and edit files, run tests and work with Git. Clone the repository locally and run `npx mastracode` from that directory.
- **Issue-to-PR workflow**: [Mastra Factory](https://factory.mastra.ai/what-is-factory) connects to an existing GitHub repo, works in sandboxes, and takes tasks through investigation, planning, implementation and review. You choose where human approvals happen. See the [setup guide](https://factory.mastra.ai/).
- **Build coding into your own assistant**: the [Mastra Code customization guide](https://code.mastra.ai/customization) shows how to embed it in an application and add your own tools, modes and subagents. It is the more focused coding reference alongside the general-purpose [Agent Harness starter](https://github.com/mastra-ai/template-agent-harness).

## Starting point: Agent Harness

Guidance from Mastra: start with [Agent Harness](https://github.com/mastra-ai/template-agent-harness) for the reusable assistant layer. It is the official general-purpose starter. There is no single all-in-one repo with a full Hermes-style skill library and every integration already wired up.

### Included out of the box

- A working agent with conversation memory
- Task tracking
- Web search and page fetching
- Local file and shell tools with approval gates
- Recurring schedules that persist across restarts
- Local storage, observability and Studio for testing

### What to add for this use case

- **Gmail, Calendar and other services**: [Mastra Connect](https://mastra.ai/docs/mastra-platform/connect) provides tools and managed authorization. See the [Gmail setup](https://mastra.ai/integrations/email-calendar/google-mail) and [Calendar setup](https://mastra.ai/integrations/email-calendar/google-calendar). Authorize the accounts and add the tools to the agent. Connect requires a platform project, but the app can run locally or self-hosted. You can also connect your own [MCP servers](https://mastra.ai/docs/connections/mcp).
- **Browser tasks**: add a [browser provider](https://mastra.ai/docs/browser) such as AgentBrowser or Stagehand for clicking, forms and logged-in sessions. The starter's web search and fetch tools don't provide that interaction layer.
- **Documents and coding**: file editing and shell execution are included. PDF ingestion and retrieval and specialized coding workflows need configuration. The [Chat with PDF template](https://mastra.ai/templates/chat-with-pdf) is a useful reference for documents.
- **Reusable skills and delegation**: add the assistant's own [filesystem-backed skills](https://mastra.ai/docs/sandbox/skills) and [specialist subagents](https://mastra.ai/docs/subagents). The bundled Mastra development skill helps you build with the framework. It isn't a broad library of end-user assistant skills.

## Agent architecture

Mastra recommends specialized subagents:

1. [Supervisor agent](https://mastra.ai/examples/v0/agents/supervisor-agent)
2. [Subagents](https://mastra.ai/docs/subagents)

**Hotel brain**: Mastra Knowledge can be used to build a company brain. See [Knowledge overview](https://mastra.ai/docs/knowledge/overview).

## References

- Mastra docs index: <https://mastra.ai/llms.txt>
- Mastra doc sections: Get Started, Develop, Agents, Workflows, Harness, Memory, Knowledge (Alpha), Subagents, Skills, Channels, Signals, Sandboxes, Browser, Classifier, Connections, Storage, Server, Studio, Auth, Deploy, Traces, Metrics, Evals, Guides
- Existing voice agent code: `daisy-voice-agent-svc-reference/`
- Available ResNexus PMS APIs: `resnexus_api_call/RESNEXUS_API_REFERENCE.md`
