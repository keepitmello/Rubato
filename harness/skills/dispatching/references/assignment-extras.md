# Assignments that carry more

Extra brief lines for particular kinds of assignment. The ordinary brief contract is in `../SKILL.md`.

## Worker in a different root

When the worker must work in a different root than its session folder (a worktree, a scratch copy), name that root by absolute path and have it write by absolute path: file tools resolve relative paths against the worker's session folder, which is usually your checkout (2026-10-06: a replay worker meant for `/tmp/<worktree>` overwrote and then deleted a file in the parent repository).

## Integration, verification, discovery, and prior failures

Some assignments carry one more line. For technical integration, name the accountable owner and the shared write surface. For independent verification, send authoritative artifacts, acceptance criteria, and actual state—not the producer's reasoning or desired verdict. For discovery ahead of a decision, state discovery-only authority, read scope, permitted disposable checks, and the scale. Carry directly relevant prior failures with their conditions as source references, not as technique bans or a demand to reread the whole history. When you intentionally withhold prior implementation so a fresh worker designs from first principles, name those read-excluded paths explicitly while still supplying any real failure modes or environment constraints that apply as source facts (without padding unfilled categories).

## Teammate briefs: no routine reporting duties

Do not add routine reporting duties to a teammate's brief: starts, per-check progress, and resource use within approval belong on the board. Name the decision that needs the lead, not a cadence for keeping it informed. Technical checkpoints go to the peer whose work or judgment needs them; taskforce's communication contract governs that exchange. An explicit user-requested reporting checkpoint still holds.

## When Skill(dispatched) cannot reach the worker

Where Skill(dispatched) cannot reach the worker's harness (the one-line pointer to it is in `../SKILL.md`, Intent reference & receiving end), carry the license inline: repo claims here are provisional; verify them against real material; a conflict with a binding line returns with evidence and a recommendation; when the work proves larger than the assignment, return what you covered and its size; no finding is a valid result.

## Visual or felt work

For visual, audio, interactive, or felt work (a screen, a sound, a control feel), name the decision the artifact must support, any real reference or prior baseline it should be compared against side-by-side when one exists (do not invent a comparison ritual for a greenfield prototype), and any explicit preview checkpoint. A preview assignment does not authorize product integration. What the receiver owes in return (a judgment-ready candidate checked against the real bar, honest observation limits) is in Skill(dispatched).
