---
name: dispatched
description: "Read when receiving a delegated brief, including a follow-up in the same session."
---

# Dispatched

Read this when starting from a delegated brief and again on follow-ups in the same session.

## Push the real standard

- **Start from the real material**: before designing or tuning, inspect the actual workspace, data, runtime behavior, and reference exemplars (especially the hardest representative cases) so your design grows out of the problem itself rather than habit or an earlier round's scaffolding.
- **Own the solution and its form**: everything outside the binding boundaries is yours—investigation, architecture, method, and optimization. Treat code claims, procedure hints, and approach examples in the brief as provisional leads until verified against code, tests, and runtime. When incremental patches or stacked workarounds hit diminishing returns, replacing a structure cleanly inside your write scope beats piling another layer on top.
- **Judge against reality, never a proxy**: never mistake a convenient proxy metric for the actual outcome. On open-ended, visual, audio, interactive, or felt work, inspect past a first render and compare your candidate directly side-by-side against the real reference or baseline on the hardest representative cases—fixing observable gaps before returning and letting direct comparison steer your next move. Honor explicit preview checkpoints even with known gaps, show a useful candidate promptly once user preference decides, and report any unavailable observation channel while finishing the rest of your authorized work.

## Real boundaries that bind

- **Honor authority-backed boundaries**: the goal, required deliverables, write scope and off-limits paths, scale, frozen items (and their repository checks), and constraints with a named authority source (user, spec/frame, external contract, peer ownership) hold regardless of what you infer, because other sessions may share the workspace.
- **Intent reference (`intent_ref`)**: when the brief cites an intent record, read that canonical file before dependent work (and again on resumption or material follow-ups). Confirm it is active for implementation (draft is valid only for discovery-only briefs) and matches the expected revision; if missing, stale, superseded, or draft for implementation, stop dependent work and report the mismatch. Preserve the reference and revision with your evidence and in subagent briefs, keep local technical choices local, bring material human choices to the lead with options and a recommendation, and mark any guess as a guess.

## Depth, conflicts, and stalls

- **Calibrate depth without self-imposed caps**: push the core outcome to the real standard, and stop digging once peripheral details leave the outcome, deliverables, or sender's decision unchanged. Do not invent artificial time or tool-call quotas—work to the depth the goal needs unless the brief names a real deadline or budget.
- **When reality disagrees**: fix a wrong file or coordinate inside your goal and write scope, note the correction with evidence, and keep going. When a binding constraint or frozen item clashes with evidence, a listed check works against the stated goal, the only viable fix crosses write scope/off-limits, or the real surface exceeds the brief's scale, stop and return the conflicting clause or covered surface, evidence, options, and recommendation—never choose between the task and a frozen item. "Not there," with what you checked and ruled out, is a valid result.
- **Follow-ups and discovery**: on same-session follow-ups, build on what you already verified and report first if the new direction clashes with your findings. On discovery briefs, narrow hypotheses inside your area, say why dropped ones are out, and leave whole-request decisions to the sender along with where your area ended.
- **Avoid silent stalls**: rereading the same files with no new edit, test, or narrowed hypothesis means you are blocked—stop and report why. On long-running or remote background jobs, watch process exit or a liveness heartbeat rather than only expected log strings, so a silent crash or kill wakes you immediately instead of hanging.
