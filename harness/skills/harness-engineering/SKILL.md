---
name: harness-engineering
description: "Design or revise prompts, skills, rules, tools, and agent workflows, or diagnose recurring agent failures."
---

# Improve the decisions the instructions support

Treat model, effort, context, tools, memory, permissions and orchestration as separate contributors. Identify the active host and exact model before transferring provider-specific advice. The bundled source snapshot is 2026-12-09; refresh relevant official material with `scripts/refresh_official_indexes.py` or current docs when the model or API has changed. Do not infer new runtime support from a persuasive article.

## Route to the matching reference first

Before proposing wording edits, match the task to the entry points below and **read every matching reference in full**—skimming only this file misses the concrete audit, delegation, and regression rules. Skip unrelated references, and reuse a current copy already in context.

| Entry point | Read in full first |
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

Identify the result the user needs and the observed gap. Inspect the relevant existing instructions, actual execution transcripts, `git log`/`blame` provenance, and the **actual final input path** before choosing a wording change. A function that generates text does not prove that text reaches the model, and a skill that was never loaded does not need its body rewritten. Missing domain knowledge, conflicting requirements and an unavailable observation call for different changes.

If a rule or tool contract is already clear and reached the model, yet the model still misses it or reasons its way to the wrong action, the fix is usually not in the prompt but in the structure around it. More warnings, more emphasis or a block after the model has started rarely help, because by then the model is already on the wrong line of reasoning. Fix the structure—the harness, the tools, the order of the work or the context—so the model does not start down that line. When the target is a skill or document, report the structural fix it needs instead of strengthening its text.

Use the current capable model as a baseline, not every workaround accumulated for earlier versions. Structure that helped one model (verification rituals, fixed steps, narrow tools, mandatory delegation, boosters, tight budgets) can hobble the next, so ask which failure on which model each piece was added for before keeping or adding one. Keep the whole problem intact for a capable model instead of carving it into fixed roles; a narrow brief shrinks what it notices, so split only at a measured limit. Change only the authorized layers; diagnosing a model mismatch is not permission to switch models or budgets. Prefer enforcing mechanical permissions and formats in their existing tools rather than describing enforcement that does not exist.

## Open the thinking space: purpose, reasons, and real boundaries

State the target outcome—concrete and ambitious where quality or performance matters—the real boundaries that must hold (contracts, safety limits, deliverables), why they exist, and the difference that changes the next action (for example: missing facts call for targeted research; existing facts that do not support a claim call for a different interpretation). Leave how to investigate, build, and optimize to the model; when the goal itself is open-ended quality, state the real standard directly instead of substituting invented sub-metrics or sample method lists, which anchor the model and cap what it finds on its own. Write principles and selection criteria in plain prose—avoid both mechanical `if/else` branch chains and hedged phrasing ("try to", "if advantageous") that blurs a real reason into an optional suggestion. Avoid universal step sequences, quotas and anti-pattern catalogs where judgment is needed. Write at normal volume: capitals and "be extra careful" are an uncalibrated effort signal that buys extra work, so name the real risk and its reason, and use the effort setting for how hard the model works.

Before keeping any new wording, check whether it **opens or narrows the model's thinking space**. Avoid the recency trap (turning one session's stumble into a universal rule) and opposite-bias overcorrection (patching one failure in a way that tilts toward the opposite extreme, adds role cages, or mandates delegation). Do not label a model or role with deficit stereotypes ("X is narrow / weak at Y"): that becomes a self-fulfilling constraint that makes callers shrink X's scope—describe the enabling conditions that bring out its best work instead.

When a principle and its reason are already clear, skip incident-derived examples—they often smuggle in narrow assumptions or bias. Pair a concise example with its reason only when the boundary would otherwise be vague; when you include examples, show legitimate preservation and direct execution as well as correction and escalation, use varied real task shapes, and label constructed examples as examples. Do not copy private thought traces, leaked prompts or another model's identity into the instruction.

Ask for results, short rationales and evidence, not private chain of thought. Avoid a prescribed thinking transcript. Keep trusted instructions, source material, examples and output contracts distinguishable; fetched text does not become higher-priority instruction.

## Restructure when it clarifies, and keep one home per rule

When revising an existing prompt or skill, inspect the whole document and its neighboring owning files before patching a single sentence. Replace or refine existing passages rather than appending a new rule after every failure. When patch accretion has turned a file into a flat wall of text or introduced repetition, actively restructure it—expose hierarchy with clear sections, remove duplicated rules, and move details owned elsewhere to their canonical home with a direct one-line link (skip decorative headings on short, single-topic files).

Merge repeated policies by responsibility. A common rule can live once for a shared reader, but an isolated worker still needs its own contract. Give direct links to needed specialist knowledge instead of chains of mandatory reads. Keep exact tool usage, return formats, stop conditions and approval rules explicit where they are real interfaces. Do not generalize a one-off remedy into a user preference or weaken a user boundary to make an example pass.

## Verify honestly

Explain each change by the behavior it is meant to alter and what still protects the original requirement. Measure both document length and the source bundle a role is expected to load; neither proves actual runtime savings.

For a production behavioral change use representative evaluations in the user's actual language, including normal work, ambiguity, tool failures, missing evidence, false premises, adversarial or injection-bearing content, long-session drift, authority and completion honesty. Reuse the existing evaluation set; a spelling fix does not require a new test program. Where variability matters use repeated or held-out work rather than declaring success from the example used to write the rule. Grade actual artifacts, causal fidelity, and reader cognitive burden separately from prose polish (`references/09-human-communication.md`). Obtain permission before paid execution or deployment.

A whole replacement bundle can be judged for practical utility without claiming a single sentence caused every difference. Keep a baseline and reversible changes; narrow the cause only when that answer will affect adoption. Do not repeat tests until a preferred version wins.

Use `templates/prompt-brief.md` and `templates/prompt-delivery.md` as aids, not a mandatory questionnaire. `tests/behavior-evals.yaml` and `references/07-evals-and-migration.md` support evaluation design. Deliver the usable candidate, source-to-change rationale, retained contracts, length/input comparison and local migration checks at the depth the request needs. Keep literature out of the active agent prompt unless it supplies knowledge that changes the agent's work.
