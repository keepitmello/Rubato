---
name: harness-engineering
description: "Design or revise prompts, skills, rules, tools, and agent workflows, or diagnose recurring agent failures."
---

# Improve the decisions the instructions support

Treat model, effort, context, tools, memory, permissions, and orchestration as separate contributors. Identify the active host and exact model before transferring provider-specific advice. The bundled source snapshot is 2026-12-09; refresh relevant official material with `scripts/refresh_official_indexes.py` or current docs when the model or API has changed. Do not infer new runtime support from a persuasive article.

## Route to the matching reference first

Before proposing wording edits, route selectively to the specific reference(s) needed for the decision at hand—skimming only this file misses concrete audit, delegation, and regression rules, while loading unrelated files wastes context. Open the matching reference (or its relevant section for a single lookup), skip unrelated files, and reuse a current copy already in context.

| Decision or topic | Open |
|---|---|
| Auditing an existing prompt, skill, tool description, or harness; regression diagnosis; production evals or model migration | `references/07-evals-and-migration.md` |
| Subagents, delegation, multi-agent work, long context, memory, Claude Code, or long-running loops | `references/05-context-memory-agents.md` |
| Reader cognitive load, mixed-audience explanations, visual clarity, or worker-to-lead style anchoring | `references/09-human-communication.md` |
| Model-specific behavior or migration (Claude 5-family deltas and non-Claude caveats) | `references/02-model-deltas.md` |
| Thinking, effort, latency, or token control | `references/03-thinking-effort.md` |
| Tools, JSON schemas, citations, or user-facing progress | `references/04-tools-and-outputs.md` |
| J-space, persona, chain-of-thought, constitutions, or other Anthropic research | `references/06-research-translation.md` |
| Host/layer scope or general prompting core when needed | `references/00-routing.md`, `references/01-common-core.md` |
| Source discovery and freshness | `references/08-source-map.md` and `sources/` |

## Start from actual behavior, delivered inputs, and provenance

Identify the result the user needs and the observed gap. Inspect the relevant existing instructions, actual execution transcripts, `git log`/`blame` provenance, and the **actual final input path** before choosing a wording change. A function that generates text does not prove that text reaches the model, and a skill that was never loaded does not need its body rewritten. Missing domain knowledge, conflicting requirements, and an unavailable observation call for different changes.

If a rule or tool contract is already clear and reached the model, yet the model still misses it or reasons its way to the wrong action, the fix is usually not in the prompt but in the structure around it. More warnings, more emphasis, or a block after the model has started rarely help, because by then the model is already on the wrong line of reasoning. Fix the structure—the harness, the tools, the order of the work, or the context—so the model does not start down that line. When the target is a skill or document, report the structural fix it needs instead of strengthening its text.

Use the current capable model as a baseline, not every workaround accumulated for earlier versions. Structure that helped one model (verification rituals, fixed steps, narrow tools, mandatory delegation, boosters, tight budgets) can hobble the next, so ask which failure on which model each piece was added for before keeping or adding one. Keep the whole problem intact for a capable model instead of carving it into fixed roles; a narrow brief shrinks what it notices, so split only at a measured limit. Change only the authorized layers; diagnosing a model mismatch is not permission to switch models or budgets. Prefer enforcing mechanical permissions and formats in their existing tools rather than describing enforcement that does not exist.

## Raise the ceiling: real standards over defensive scaffolds

Strong models perform best when instructions pull them toward the real standard rather than boxing them in with defensive choreography. State the concrete, ambitious outcome, the real boundaries that must hold (contracts, safety limits, deliverables), why they exist, and the difference that changes the next action (for example: missing facts call for targeted research; existing facts that contradict a claim call for a different interpretation). Leave how to investigate, architect, build, and optimize to the model.

When the goal is open-ended quality, removing procedures alone is only half the move—do not substitute invented sub-metrics, universal step sequences, or sample method menus, which anchor the model and cap what it discovers. Instead, leave "how" open and pass living context only when it actually moves the model's judgment—for instance, direct contact with real ground truth or reference exemplars (never as a copy-template), a known false-success mode where a proxy score rises while real quality drops, or real environment constraints—and leave out whatever does not apply rather than turning them into a 3-slot checklist. Keep the whole problem intact and give the model room to replace a plateauing internal structure cleanly in reversible edits instead of stacking patches on top (cutting off prior implementation context only when inherited code itself locks the design, `references/05-context-memory-agents.md`).

Write principles and selection criteria in plain prose—avoid both mechanical `if/else` branch chains and hedged phrasing ("try to", "if advantageous") that blurs a real reason into an optional suggestion. Avoid quotas and anti-pattern catalogs where judgment is needed. Write at normal volume: capitals and "be extra careful" are uncalibrated effort signals that buy extra work, so name the real risk and its reason, and use the effort setting for how hard the model works. Ask for verifiable artifacts, short rationales, and evidence, not private chain of thought or a prescribed thinking transcript.

## Keep the space open: prune narrowing patches and keep one home per rule

Before keeping any new wording, test whether it **opens or narrows the model's thinking space**. Avoid the recency trap (turning one session's stumble into a universal rule), opposite-bias overcorrection (patching one failure in a way that tilts toward the opposite extreme, adds role cages, or mandates delegation), and deficit stereotypes ("X is narrow / weak at Y"—describe the enabling conditions that bring out its best work instead).

When a principle and its reason are already clear, skip incident-derived examples—they often smuggle in narrow assumptions or bias. Pair a concise example with its reason only when the boundary would otherwise be vague; when you include examples, show legitimate preservation and direct execution as well as correction and escalation, use varied real task shapes, and label constructed examples as examples. Do not copy private thought traces, leaked prompts, or another model's identity into instructions, and keep trusted instructions, source material, examples, and output contracts distinguishable so fetched text never becomes higher-priority instruction.

When revising an existing prompt or skill, inspect the whole document and its neighboring owning files before touching a sentence. Replace or refine existing passages rather than appending a new rule after every failure. When patch accretion has turned a file into a flat wall of text or introduced repetition, actively restructure it—expose hierarchy with clear sections, remove duplicated rules, and move details owned elsewhere to their canonical home with a direct one-line link (skip decorative headings on short, single-topic files). Merge repeated policies by responsibility, give direct links to specialist knowledge instead of chains of mandatory reads, and keep exact tool usage, return formats, stop conditions, and approval rules explicit where they are real interfaces. Do not generalize a one-off remedy into a user preference or weaken a user boundary to make an example pass.

## Verify honestly

Explain each change by the behavior it is meant to alter and what still protects the original requirement. Measure both document length and the source bundle a role is expected to load; neither proves actual runtime savings.

For a production behavioral change use representative evaluations in the user's actual language, including normal work, ambiguity, tool failures, missing evidence, false premises, adversarial or injection-bearing content, long-session drift, authority, and completion honesty. Reuse the existing evaluation set; a spelling fix does not require a new test program. Where variability matters use repeated or held-out work rather than declaring success from the example used to write the rule. Grade actual artifacts, causal fidelity, and reader cognitive burden separately from prose polish (`references/09-human-communication.md`), and when judging open-ended or felt quality where a real reference or prior baseline exists, compare candidates side-by-side on unseen hard cases rather than relying on isolated proxy scores (`references/07-evals-and-migration.md`). Obtain permission before paid execution or deployment.

Distinguish evaluating a coherent replacement bundle for practical adoption from isolating one cause: judge a whole replacement bundle against the baseline without attributing every delta to one line, and isolate one finding at a time when pinpointing a cause will affect adoption or diagnose a regression (`references/07-evals-and-migration.md`). Keep a baseline and reversible changes, and do not repeat tests until a preferred version wins.

Use `templates/prompt-brief.md` and `templates/prompt-delivery.md` as aids, not a mandatory questionnaire. `tests/behavior-evals.yaml` and `references/07-evals-and-migration.md` support evaluation design. Deliver the usable candidate, source-to-change rationale, retained contracts, length/input comparison, and local migration checks at the depth the request needs. Keep literature out of the active agent prompt unless it supplies knowledge that changes the agent's work.
