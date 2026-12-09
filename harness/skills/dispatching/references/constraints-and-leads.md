# Constraints and leads: comparisons, rationale, worked cases

Detail for the "What binds, and what is a lead" section of `../SKILL.md`.

## Comparisons and baselines

Preserve a baseline without freezing every alternative parameter. Keep coupled behavior together when the intended experience requires it; a one-variable comparison is a method, not default authority.

## Why frozen items get their own line

When a task and a rule conflict inside a worker, the task wins, because the task is what the worker is measured on. A rule arriving as background prose reads as a preference; the same rule arriving as a named fence with a stop instruction reads as a boundary.

## Two boundary cases

Drawn from a real incident:

- Invented constraint → observable: "Do not widen the cache invalidation" forbade the only fix. "Widen it if you must; measure the repaint delta and report it" keeps the same performance concern and lets the worker move.
- Lead vs fence: "`transcript_blocks.zig` is probably where entries are assembled; verify" is a lead the worker may overrule. "`runtime.zig` is held by another session today; do not write it" is a fence, and stays one even if the worker disagrees.
