# Follow-ups: revised choices and sessions that cannot continue

Detail for follow-up dispatches. Choosing whether to reuse the agent or start fresh is in `../SKILL.md`.

## When feedback revises a choice

When feedback revises a choice inside existing authority, record the adopted change and its reason beside the binding item it affects, and retire the superseded interim rule together with the check that enforced it. Do not append the new requirement on top of the old one or keep a second ledger.

## When `AgentSend` cannot continue the agent

If `AgentSend` says the agent cannot be continued, first inspect why and verify actual live state—running processes, background jobs, saved session or transcript files, and whether a host or server restart left the original session resumable. Never delete, abandon, or silently replace an active, suspended, or potentially resumable session without explicit user confirmation; a disconnect notice is not proof the session is dead or unrecoverable.

Only when continuation is genuinely unrecoverable (permanently evicted or expired with no resumable session) and the assignment still permits it, start a new one (or `team_replace_member` for a teammate) and pass along whatever the old one left behind (its report, files, evidence) as provisional leads to verify; if nothing was left, say so in the brief. Cancelled by the user or an explicit stop is never permission to restart the same work under a new session—report the remaining gap instead of silently changing the owner.
