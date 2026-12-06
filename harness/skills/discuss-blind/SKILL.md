---
name: discuss-blind
description: "Run an independent blind-first design or trade-off discussion with one or more peer models before revealing your own proposal. Use when an open architectural, product, or root-cause decision benefits from unanchored alternatives before comparison, rather than editing an existing draft."
argument-hint: "[topic, question, or peer model(s)]"
---

# Blind-first peer discussion

Form independent positions from the same facts before anyone sees another model's proposal, then compare the real divergences and bring the user one converged recommendation.

Showing a draft first turns another model into an editor of that draft: it tunes details inside the same premise and misses structural alternatives. Keeping the first pass blind preserves independent framing; revealing and cross-examining afterward combines the strongest parts of each view.

## When to use this—and when not to

Use a blind discussion when the structure, direction, or root cause is still genuinely open, especially when you already have a preferred proposal that could anchor a reviewer, or when the user wants another model's independent take.

Skip it for narrow mechanical checks, bugs with a single clear fix, or reviews of an already-settled artifact where the only question is whether the implementation missed a defect. Ordinary direct work or a standard review handles those with less overhead.

## Separate facts from proposals

Before sending the first blind prompt, fix your own position if you already have one (in your existing note or a short scratch file) so hindsight does not blur what changed after reading the peer's answer.

Give the peer the situation, measured facts, operational scale (who uses and maintains it, expected load, single-user local tool vs shared service), hard constraints, user goals, and pointers to the code or data to inspect. Leave out your own design, preferred option, and leading questions.

- Anchored brief (avoid): *"We plan to split the nightly job into three small-model stages; does that look right?"* — locks the peer into both the split and the model size.
- Blind brief (prefer): *"Nightly runs hit 40k tokens and stall on large files; hard constraints are X and Y; inspect `msearch/` and propose the structure you would build."* — lets the peer surface a different bottleneck altogether.

Ask the peer for its proposed structure, its rationale, key trade-offs, and any risks or hidden issues it found in the codebase. Let it choose its own analysis path rather than scripting a fixed template.

## Execution surface

Use `Agent` for the blind pass and `AgentSend` for follow-up rounds. It runs cleanly in the background, wakes on completion, writes the full response to a result file without truncation, and avoids cluttering the user's conversation list or pulling in team-board ceremony.

- **One peer (lead + peer):** spawn one `Agent` with the fact-only brief, read its result file when it finishes, then continue the same agent with `AgentSend` for comparison.
- **Multiple peers:** spawn each `Agent` in parallel with the same fact-only brief so none can see the others' first-round answers; once all return, send each peer the other round-1 result files (and your own position, if any) via `AgentSend` to compare.
- **Explicit user surface:** if the user specifically asked for a visible top-level thread, honor that, and save long outputs to files rather than relying on clipped reads.

Respect the model and effort the user asked for (or `Skill(model-guide)` when choosing); do not silently swap models or add extra peers unasked.

## Verify reality before debating opinions

When a peer's blind answer points to a factual claim, a constraint gap, or a bug in the current system, check it directly in the code, logs, or measurements before starting the next round. Verified facts settle parts of the disagreement immediately and keep the discussion on real trade-offs instead of competing guesses.

## Reveal, compare, and know when to stop

In the follow-up round, share your own proposal (or the other peers' round-1 outputs) along with any facts you just verified. Focus the exchange on the concrete divergences: where the designs disagree, what each side handles poorly, and whether a hybrid or reframed structure covers both.

Aim for a stronger decision, not performative disagreement, polite compromise, or an additive union of every peer's safeguards. Actively cut complexity that does not earn its maintenance cost at the stated operational scale; a simpler structure that preserves the hard invariants beats a heavier one built for hypothetical scale. Stop once positions converge or the remaining split is a genuine user choice (scope, risk, cost, or taste). One blind round plus one comparison round is usually enough; take another round only if a genuinely new structural option emerges and needs testing.

## What to bring back to the user

Deliver one self-contained synthesis rather than dumping raw transcripts:

- the converged recommendation, or the exact trade-off that needs the user's call;
- a compact comparison of the key divergences—what came from each side and why it was adopted, combined, or dropped;
- newly verified facts or system gaps uncovered during the discussion;
- file paths to the raw round outputs if the user wants to inspect them.

Discussing a direction does not authorize code changes or an unapproved scope shift; wait for the user's go-ahead before editing or spinning up execution.

## Related skills

- Model choice and approval: `Skill(model-guide)`
- General subagent handoff rules: `Skill(dispatching)`
- Keeping the final structure minimal and maintainable: `Skill(keep-simple)`
- Reframing when a valid critique would blunt the user's aim: `Skill(metaframe)`
- Moving an approved direction into multi-owner execution: `Skill(agent-taskforce)`
