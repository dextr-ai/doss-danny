---
name: pms-capabilities
description: What the hotel's PMS can do, what Dextr PMS covers instead, and how to add a capability.
---

# Capabilities

`pms/<provider>/capabilities.yaml` lists each capability with `by`:
- `resnexus`: the PMS API does it (`api:` names the endpoint).
- `dextr_pms`: ResNexus has no API for it, so Dextr PMS does it (data in Danny's database or in rules.yaml).
- `none`: nobody does it yet. Danny tools that need it can't be switched on (the linter refuses).

`stack_list_capabilities` shows the map with the Danny tools that use each capability. Every Danny tool lists `requires_pms`.

Today's Dextr PMS covers: finding bookings Danny made (the bookings ledger), pet fees and length-of-stay discounts (recorded as charges to collect/settle), extras and gift cards for sale (the `catalog` config type + orders with inventory), payment links (setting `payments`, skill `payments`) and the team's job list for whatever ResNexus can't take by API (setting `staff_tasks`, skill `staff-tasks`). The `dextr_*` MCP tools read and update them. What ResNexus itself can and can't do: skill `resnexus`.

# When an owner asks for something the PMS can't do

1. Check `stack_list_capabilities`.
2. `resnexus` → use it. `dextr_pms` → it's covered; configure it (usually rules.yaml). `none` → tell the owner it isn't built yet and offer to build it.
3. Building it: storage in `src/dextr-pms/store.ts` (operational data, with a table in `src/store.ts`) or a config type (config data), a Danny tool in `src/danny/tools.ts` with `requires_pms`, an MCP tool in `src/mcp/dextr.ts` if staff need to see or manage it, tests, and the capability flipped to `by: dextr_pms` — planned by the planner, built part by part by the coder until checks pass, reviewed, then `apply_code_change` (skill `backend-change`).
