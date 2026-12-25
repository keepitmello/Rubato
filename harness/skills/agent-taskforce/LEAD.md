# Lead

## 1. Choose the smallest useful shape

| Shape | When to use | Verification |
|---|---|---|
| **Direct work** | Scope is settled and fits cleanly in this conversation | Lead checks directly |
| **Subagent(s) (`Agent` + `AgentSend`)** | Default for cohesive single outcomes (even deep multi-turn work) or independent parallel slices that do not need direct peer messaging, a shared board, or Native Pi 2-level fan-out | Owner verifies against reality; sender checks delivery |
| **Owners-only team (`team_create`)** | Default team shape when work genuinely benefits from direct peer `team_send` across separable outcomes, a shared durable board + batch completion, or Native Pi 2-level `Agent` fan-out | Owner verifies against reality and delivers |

Keep a cohesive single outcome with one continuing `Agent` (`Agent` + `AgentSend`) rather than wrapping it in team ceremony. Use a 1-owner team only when that owner specifically needs Native Pi 2-level `Agent` fan-out or you expect to attach peers on a shared board. Do not add a standing verifier or pad a roster to look thorough.

## 2. Verification (owner verifies by default; independent review is optional)

- **Default — Owner verifies against reality and delivers:** Owners verify their own work directly against runtime behavior, tests, and any real baseline or reference before handoff. Do not run a post-delivery review ritual or attach a standing t=0 verifier by default.
- **Optional fresh independent review:** Run a fresh single-pass review (`Agent`, or a temporary verifier teammate only when direct peer defect iteration pays for it) **only** when mistake cost is genuinely high (money/ledgers, security/auth, data migrations, major external releases) or when the builder may be anchored on a hard, open-ended, or subjective judgment. See `teammate/independent-verifier.md` and `references/06-quality-and-evals.md`.

## 3. Resolve open direction—no separate roster gate

Read `Skill(work-intent)` before starting whenever you would have to decide what to make or how far to go, or when durable cross-session intent is needed. Reuse an existing approved intent/spec/active `FRAME_LOCK` when one exists; `references/04-framing-bridge.md` handles frame conflicts.

When the user's goal is already clear—or when running discovery to gather facts before proposing a direction—launch the smallest useful team immediately from authorized models in `Settings › Models` without pausing for separate roster approval. Ask for user confirmation only when what to make or how far to go is genuinely open, an approval-gated model is requested (`Skill(model-guide)`), or an irreversible action is involved; in a conversation Segno started, Segno gives that acceptance. When a durable intent exists, carry its exact `intent_ref` and canonical workspace into briefs and board tasks.

## 4. Staff by outcome and brief once

Read the active runtime adapter and `Skill(model-guide)`. Name each member's model, outcome, write boundary, and evidence path. Preserve the user-chosen lead model; all authorized models can own or verify, subject to `model-guide` fitness notes.

- **Integration:** When outputs combine, assign technical integration and the shared write surface to one existing owner—never invent a separate integrator role or pull integration back into the lead.
- **Briefs:** Write one crisp, self-contained brief with `Skill(dispatching)` (using `templates/task-brief.md` only as a short reminder of team-specific fields like peers and integration owner—never as a form to fill). Leave local method, internal structure, edge cases, and unknown external behavior to the owner. Keep lead approval in a brief only for what is beyond the owner's authority, and give changes to a shared surface to its integration owner. Name affected peers so they coordinate directly.
- **Continuity & lean cleanup:** Keep active owners through fixes and rechecks. Like-for-like recovery uses `team_replace_member`; adding an outcome/member uses `team_add_member`. Shut down finished members that are no longer needed (`team_shutdown_request`) and delete completed teams (`team_delete`) so rosters never bloat.

## 5. Operate while the team runs (and break stalled loops)

Stay with the user on goal, direction, and open choices. `team_create` automatically seeds one initial board task per member so the runtime delivers one aggregate completion wake when members close their board work; add or update board tasks with `team_task_create`/`team_task_update` only when splitting further work.

- **Stay out of routine execution:** Owners choose local methods, runs, and subagents (listing subagents in their result). Peers exchange interfaces and defects directly without lead relay.
- **Circuit breaker (when optional review is used):** Step in if a reviewer–owner loop exceeds **2–3 back-and-forth rounds** on the same claim, or if **15–20 minutes** pass with peer traffic but no user-facing artifact progress. Inspect the actual artifacts, cut forensic or out-of-scope checks, narrow to material defects, or end the review if it is blocking progress rather than helping.
- **Slot discipline (when a verifier teammate is used):** Verifiers do not spawn subagents by default (requires explicit lead approval) so they cannot starve owner concurrency slots.
- **Short returns & intent changes:** Recover short/blocked owner returns in that session per `Skill(dispatching)`. On a material user-confirmed intent change, pause only affected work, update the single intent record, and notify only affected owners once.

## 6. Deliver against current intent

Reread the current intent and decisive artifacts before final reply. Never claim independent verification when only owner checks ran. Report what changed, decisive evidence, material choices made, and remaining gaps or unverified items in plain language. Shut down finished members or delete the completed team (`team_delete`) once no further follow-up is expected, and update durable docs when needed.
