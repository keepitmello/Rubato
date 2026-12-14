# Source map and freshness policy

This skill was first synthesized from official Anthropic material available on 2026-08-02. Model deltas, the audit workflow and the source indexes in `sources/` were refreshed on 2026-12-09.

## Corpus layers

### Tier A: current operational guidance

Load first. Current model prompting guides, general prompting best practices, thinking and effort docs, preserved-thinking docs, tool-use docs, context and memory docs, Agent Skills guidance, Claude Code guidance and evaluation docs.

The official `claude-api` skill's shared guides are the most current per-model reference and the canonical source for the audit procedure summarized in `07-evals-and-migration.md`:

- `prompt-audit.md` and `harness-audit.md`: provenance-first audits of prompt text and harness code, the four-class triage, the keep list, report shape and one-at-a-time verification
- `model-migration.md`: breaking changes, effort calibration, behavioral shifts and checklists per target model
- `models.md`: current IDs, context and output limits, prices
- `cost-optimization.md`: levers in order (caching, input tokens, loop hygiene, output, batch, effort and budgets, model choice), including the elapsed-time and task-budget recipes

Raw files: `https://raw.githubusercontent.com/anthropics/skills/main/skills/claude-api/shared/<file>`.

### Tier B: model-specific evidence

Use for model deltas and regression cases: release pages, migration guides, published product system prompts and current system cards.

### Tier C: engineering practice

Use for harness design: Unhobbling agent harnesses (2026-12-08), effective agents, context engineering, multi-agent research, verification practice, when to fold subagents into the main loop, tool design, Agent SDK patterns and agent evaluations. Engineering posts from before the Claude 5 generation describe harness structure that was right for their model; read them with their date and model in mind (`sources/research-engineering.csv` marks these "Model-dated").

### Tier D: research interpretation

Use to derive hypotheses and tests, not to fill the always-loaded system prompt: J-space, chain-of-thought faithfulness, introspection, persona research, constitutions, values and model-written evaluations.

### Tier E: examples and legacy teaching material

Cookbooks, courses, the interactive prompt tutorial, old long-context experiments and the think-tool article remain useful for examples. Check model IDs and API assumptions before copying code or prompt text.

## Included source files

- `sources/platform-docs-relevant.csv`: prompt-relevant pages selected from the complete Platform index
- `sources/claude-code-docs-relevant.csv`: prompt- and harness-relevant Claude Code pages
- `sources/research-engineering.csv`: official research and engineering posts with operational notes
- `sources/system-cards.csv`: Claude 5-family system cards and how to use them
- `sources/github-learning-resources.csv`: official repositories, including the `claude-api` skill's shared guides
- `sources/anthropic-platform-llms.txt`: complete official Platform index snapshot
- `sources/claude-code-llms.txt`: complete official Claude Code index snapshot

## Freshness rule

Refresh before relying on exact model IDs, effort levels and defaults, thinking modes, beta headers, availability, pricing, limits or release behavior. The conceptual common core changes slowly; model deltas, the audit procedure and API details change with each release, and each new section in the official migration guide is a trigger to re-audit.

Run:

```bash
python3 scripts/refresh_official_indexes.py --out-dir sources/refreshed
python3 scripts/lint_skill.py .
```

The refresh script downloads the official indexes and reports prompt-relevant links. It does not rewrite the skill; review the diff, copy the index files into `sources/`, and add newly relevant pages to the curated CSVs by hand.
