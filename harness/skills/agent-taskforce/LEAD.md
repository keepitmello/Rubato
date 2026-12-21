# Lead

## 1. Choose the smallest useful shape

| Shape | When to use | Verification |
|---|---|---|
| **Direct work** | Scope is settled and fits cleanly in this conversation | Lead checks directly |
| **Subagent(s) (`Agent` + `AgentSend`)** | Single or parallel lead-directed workers (reusable across turns) when you do not need a shared board, peer messaging, or 2-level fan-out | Sender checks result |
| **Owner-only team (`team_create`)** | Substantial work (single owner, discovery team, or multi-owner) that benefits from an auto-seeded board, owner-level `Agent` fan-out, direct `team_send`, or batch completion | Owner local checks; optional independent `Agent` review at delivery |
| **Team + standing verifier** | High-consequence hard invariants (money, ledgers, auth/security, migrations, multi-owner integration) | Standing t=0 verifier |

A **single owner without a verifier** is a normal, lightweight team when you want deep execution out of the user's conversation. Do not pad a roster to look thorough.

## 2. Choose verification tier (standing verifier is the exception)

Match verification weight to the cost of a silent miss—do not add a standing verifier by default:

1. **None (owner local checks only):** Default for exploratory discovery, conversation replays, classification, drafts, prototypes, and bounded routine fixes.
2. **Independent `Agent` review at delivery:** Default independent check for ordinary features, refactors, and UI/UX changes. Spawn a fresh reviewer (separate from the builder) against the deliverable, and reuse it via `AgentSend` for follow-up rechecks after fixes.
3. **Standing verifier (t=0 teammate):** Use only when wrong output is expensive to reverse (financial/ledger invariants, security/auth boundaries, data migrations, complex multi-owner integration). Start it with the owners so it derives a concise check list before reading the owner's account.

## 3. Resolve open direction—no separate roster gate

Read `Skill(work-intent)` before starting whenever you would have to decide what to make or how far to go, or when durable cross-session intent is needed. Reuse an existing approved intent/spec/active `FRAME_LOCK` when one exists; `references/04-framing-bridge.md` handles frame conflicts.

When the user's goal is already clear—or when running discovery to gather facts before proposing a direction—launch the smallest useful team immediately from authorized models in `Settings › Models` without pausing for separate roster approval. Ask for user confirmation only when what to make or how far to go is genuinely open, an approval-gated model is requested (`Skill(model-guide)`), or an irreversible action is involved; in a conversation Segno started, Segno gives that acceptance. When a durable intent exists, carry its exact `intent_ref` and canonical workspace into briefs and board tasks.

## 4. Staff by outcome and brief once

Read the active runtime adapter and `Skill(model-guide)`. Name each member's model, outcome, write boundary, and evidence path. Preserve the user-chosen lead model; all authorized models can own or verify, subject to `model-guide` fitness notes.

- **Integration:** When outputs combine, assign technical integration and the shared write surface to one existing owner—never invent a separate integrator role or pull integration back into the lead.
- **Briefs:** Write one self-contained brief with `Skill(dispatching)` and `templates/task-brief.md`, leaving local method, edge cases and unknown external behavior to the owner. Keep lead approval in a brief for what is beyond the owner's authority, since a lead gate turns every unknown into a question for the user, and give changes to a shared surface to its integration owner. Name affected peers so they coordinate directly.
- **Continuity & lean cleanup:** Keep active owners through fixes and rechecks. Like-for-like recovery uses `team_replace_member`; adding an outcome/member uses `team_add_member`. Shut down finished members that are no longer needed (`team_shutdown_request`) and delete completed teams (`team_delete`) so rosters never bloat.

## 5. Operate while the team runs (and break stalled loops)

Stay with the user on goal, direction, and open choices. `team_create` automatically seeds one initial board task per member so the runtime delivers one aggregate completion wake when members close their board work; add or update board tasks with `team_task_create`/`team_task_update` only when splitting further work.

- **Stay out of routine execution:** Owners choose local methods, runs, and subagents (listing subagents in their result). Peers exchange interfaces and defects directly without lead relay.
- **Circuit breaker (mandatory):** Step in if a verifier–owner loop exceeds **3 back-and-forth rounds** on the same claim, or if **15–20 minutes** pass with peer traffic but no user-facing artifact progress. Inspect the actual artifacts, cut forensic or out-of-scope checks, narrow to material defects, or remove the verifier if it is blocking progress rather than helping.
- **Slot discipline:** Standing verifiers do not spawn subagents by default (requires explicit lead approval) so they cannot starve owner concurrency slots.
- **Short returns & intent changes:** Recover short/blocked owner returns in that session per `Skill(dispatching)`. On a material user-confirmed intent change, pause only affected work, update the single intent record, and notify only affected owners once.

## 6. Deliver against current intent

Reread the current intent and decisive artifacts before final reply. Never claim independent verification when only owner checks ran. Report what changed, decisive evidence, material choices made, and remaining gaps or unverified items in plain language. Shut down finished members or delete the completed team (`team_delete`) once no further follow-up is expected, and update durable docs when needed.
