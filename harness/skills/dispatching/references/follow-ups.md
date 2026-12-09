# Follow-ups: revised choices and sessions that cannot continue

Detail for follow-up dispatches. Choosing whether to reuse the agent or start a new one is in `../SKILL.md`.

## When feedback revises a choice

When feedback revises a choice inside existing authority, record the adopted change and its reason beside the binding item it affects, and retire the superseded interim rule together with the check that enforced it. Do not append the new requirement on top of the old one or keep a second ledger.

## When `AgentSend` cannot continue the agent

If `AgentSend` says the agent cannot be continued, first tell why. Evicted, crashed or expired is an execution failure: when the assignment still permits it, start a new one (or `team_replace_member` for a teammate) and pass along whatever the old one left behind (its report, files, evidence) as leads to verify; if nothing was left, say so in the brief. Cancelled by the user or an explicit stop is not permission to restart the same work under a new session — report the remaining gap instead of silently changing the owner.
