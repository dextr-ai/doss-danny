## What does this PR do?

<!--
One or two sentences describing the change and why it's needed.
The description must stand on its own for someone who wasn't in the conversation.
Don't refer to private docs, chats or plans ("Part 1 of the plan", "as discussed on <date>").
If the context matters and can be shared, make it a shared doc and link it; if it can't, leave it out.
-->

## Type of change

- [ ] feat — new feature
- [ ] fix — bug fix
- [ ] chore — refactor, cleanup, dependency update
- [ ] test — adding or updating tests
- [ ] docs — documentation only

## Key changes

<!--
- List the main changes made (files, logic, behaviour)
- Keep it brief — reviewers will read the diff
-->

## How to test

<!--
Steps to verify the change works as expected.
Include relevant env setup, API calls, or test commands.
-->

- [ ] Tested in sandbox
- [ ] QA done — by: <!-- name of who did QA, or "Not done" -->

## Shortcuts taken

<!--
Known limits you accepted to ship on time, each with when it should be fixed, or "None".
State each gap as a plain fact (e.g. "There's no route to reply to an escalation yet"), not as a part of a plan.
-->

## Checklist

- [ ] Tests added or updated where applicable
- [ ] `README.md` updated if routes, payment flows, stack, or setup changed
- [ ] No unrelated changes included
- [ ] New env vars added to dev/sandbox too, with their own secret values (never prod's), or "None"
- [ ] New third-party accounts use a company email (not a personal one) and their logins are in 1Password, or "None"
- [ ] DevOps told about any infra this needs (S3, SES, queues, etc.) before it goes to prod, or "None"