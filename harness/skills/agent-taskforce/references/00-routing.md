# Execution shape routing

*Lead.* Pick the smallest shape that fits the work; reconsider when dependencies or user needs change.

- **Direct work:** Scope is settled, needed state is already in context, and work fits without burying the user conversation.
- **Subagent(s) (`Agent` + `AgentSend`):** Default for cohesive single outcomes (even deep multi-turn work), isolated lookups, parallel independent slices, or an optional fresh single-pass review. Continue the same subagent on related work.
- **Owners-only team (`team_create`):** Default team shape when work genuinely benefits from direct peer `team_send` across separable outcomes, a shared durable board + batch completion, or Native Pi 2-level `Agent` fan-out. Do not wrap a single cohesive outcome in team ceremony without one of those benefits.

Assign technical integration to one existing owner whenever outputs combine. Owners verify against reality and deliver by default; add a fresh independent review only when mistake cost is genuinely high (money/ledgers, security/auth, migrations, major external releases) or builder anchoring is a real risk. `LEAD.md` owns direction confirmation and launch authority (no separate roster gate on authorized models for a clear goal or discovery).
