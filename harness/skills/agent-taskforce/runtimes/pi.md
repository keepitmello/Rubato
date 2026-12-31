# Runtime — rubato-pi

*Lead and teammates.* The harness supplies execution; the skill supplies authority
and responsibility. These are the Pi edition's surfaces, not Codex role files.

| Concern | Surface |
|---|---|
| Lead | Current user-facing rubato-pi session |
| Continuing owner/verifier | `team_create` member (authorized models launch directly on a clear goal or discovery per `LEAD.md`; confirm open direction, approval-gated models, or irreversible scope first) |
| Roster change during the run | Lead-only `team_add_member` adds an owner/verifier to the same team under a new name; removal is `team_shutdown_request`, then `team_approve_shutdown` |
| Subagent | `Agent`, continued with `AgentSend` |
| Agent status/results | Completion pointer plus its result file; the notification is not work acceptance |
| Team communication | Direct peer `team_send` mailbox |
| Shared assignments/evidence | Team board/tasklist (put `intent_ref`, links, and notes in task descriptions or result artifacts) |
| Lifecycle | Existing `team_*` shutdown request/response tools |
| Unavailable member recovery | Lead-only `team_replace_member`, keeping the same team/member address: for a failed/unavailable member, or a model change the user approved (`user_approval_ref`) |
| Local delegation | Owners can spawn `Agent` support within their authority (listing each one's model and purpose in their result); optional verifiers need explicit lead approval before spawning subagents |

Verifiers keep write tools for authorized test fixtures; tool presence is not permission to make production repairs.

Each `team_create` member declares `kind: owner|verifier` and omits `model` when any pool model fits (`tier` defaults to `"standard"`; pass `tier: "deep"` for Deep, preferring cross-family for verifiers), or passes an explicit `model` from `Skill(model-guide)`, plus optional `effort`. The current session is the lead and is never declared as a member. A one-off `Agent` omits `model`/`preset` to auto-pick via `tier` (`"standard"` default, or `"deep"`), or passes an explicit `model`/`preset`. Omit `effort` unless an override is warranted; configured defaults apply. Preserve approval-gated model rules and report requested vs actual model/route if they differ.

A completed resident teammate is waiting, not broken; continue it with `team_send`.
For a failed/lost execution or a completed session that has been disposed/evicted,
use `team_replace_member` with the current task id and an approved exact model.
Do not create a separate team for its replacement: that splits peer addresses.
Carry the same intent, artifact paths, checked revisions and outstanding requests
in the English handoff. Unread mail and board ownership stay with the member;
consumed requests need the handoff, and old verdicts do not cover later edits.
Recovery does not authorize a model/cost change or reopening approved shutdown; a model change the user approved goes through the same tool with `user_approval_ref`.

When the team needs another outcome or reviewer, add the member to the existing team with
`team_add_member` and the same English brief a `team_create` member gets; a second
team splits peer addresses and the board. Peers can message the new name at once.
Tell the peers it must coordinate with and record its assignment on the board.
To remove a member, `team_shutdown_request` gives it one turn to persist its result
and handoff; `team_approve_shutdown` then stops it and takes it off the roster and
the completion wake. The board has no reassignment: first mark its open items
completed (`team_task_update` with `owner` set to that member) or deleted, and create
fresh items for whoever takes the work over; an open item still holds the batch. A
removed member's name and mail stay with it; add a successor under a new name. Names
are normalized to lowercase-hyphen form, and the result reports the actual name.

A team lead and an owner read the result artifact or board rather than replaying a
child's transcript; a completion carries its result file path. A teammate's normal
turn end does not wake the lead — one aggregate wake arrives when the run's assigned
board work is closed and its members are parked. Do not duplicate that notice with
individual completion messages to the lead. `team_send` requires explicit `delivery: "queue" | "steer"` (no default): `queue`
wakes an idle recipient or waits for its current turn to finish (use for checkpoints,
reviews, answers, and handoffs); `steer` interrupts at the next tool boundary (use
only for urgent stops, direction changes, wrong premises, or retracted checkpoints). Follow the role's communication contract to choose recipients.
A quiet artifact/board update does not trigger a reporting reminder. The lead's own
discovery subagent is distinct from a continuing owner.

`worktreePath` provisions an actual worktree. It does not isolate ports, processes,
memory or quotas. Allocate shared resources when contention matters. The integration
owner coordinates technical combination and checks; the lead does not supply an
alternative session manager or become the technical integrator.

## Intent linkage and state

Carry the same `intent_ref` (path, revision, status) and canonical workspace through briefs and board task descriptions. Do not add unsupported arguments to `team_create` or `Agent`. A provisioned worktree is not a new intent.

A session ending or returning on scale or a stop does not complete an unsatisfied board
outcome. Record its evidence, remaining work, and return reason in the result artifact (and board task description when splitting follow-ups).
Refresh references on accepted intent changes and tie prior evidence to the
revision actually checked.

Use the installed runtime's authentication and tool discovery; do not launch a substitute runtime to fill an observation gap.
