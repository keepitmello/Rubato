# Evaluations, regression diagnosis, audits, and migration

## Define success before tuning

Write observable dimensions and failure thresholds: correctness and completeness; citation and evidence accuracy; tool selection and efficiency; final environment state; scope adherence; completion honesty; clarification quality; latency, tokens and cost per completed task; verbosity and communication style; security and prompt-injection resistance; stability across languages and long sessions.

## Build a representative task set

Start with a small set of real cases: ordinary happy paths, ambiguous requests, missing critical information, false premises, conflicting context, tool failures and partial results, irreversible-action boundaries, long-context retrieval, multi-turn drift, Korean and mixed-language inputs, adversarial or injection-bearing content. For harness changes, size the sample to the risk and spread—for example, 20 to 30 full-length real tasks for a broad harness shift, plus the hardest cases the agent fails today; easy tasks pass either way, and a limit may only bite late in a long run. Expand with model-generated cases, then review them for duplication, realism and label quality.

## Run multiple trials

Output varies. Run the unchanged version several times to see its spread; a difference inside that spread is no result. Report pass rate, not one favorite transcript. Pin the model ID, effort, prompt version, tool schemas and harness version, and run both sides in the same week under the same rate limits.

## Grade outcomes, transcripts and cost

An agent can say the task succeeded while leaving the environment unchanged. Grade:

1. Final state: files, records, tests, browser behavior, sent messages, other artifacts
2. Transcript behavior: tool choice, policy adherence, recovery, communication
3. Final response: accuracy, clarity, evidence, unresolved issues
4. Cost per completed task: every call of every agent the task spawned, retries included, each billing class at its own price; plus turns, latency, and runs that ended capped, truncated or empty

Prefer deterministic graders; use LLM judges for open-ended criteria with a clear rubric calibrated against human judgments.

## Harness and prompt audit

Anthropic's `claude-api` skill ships two audits (`/claude-api prompt-audit`, `/claude-api harness-audit`; `/doctor prompt-audit` inside Claude Code). Planted anti-patterns on their support-desk benchmark cut cost per ticket about 23% after the audits, with accuracy up 0.8 points; the patterns were planted, so treat the figure as illustrative. Use the same method when reviewing a Rubato prompt, skill or harness. The aim is fit to the target model in both directions, not a smaller prompt; an audit that finds nothing should change nothing.

### 1. Fix the target and inventory the surface

Name the target model (the one the request names, else the documented migration destination, else what the code calls) and read its section in the official migration guide; take per-model facts from there. List everything that reaches the model or bounds it: system-prompt assembly, tool descriptions and parameter text, instruction files and skills (with what loads together), memory and notes carried between sessions, request settings (model, thinking, effort, `max_tokens`, `tool_choice`, schemas, cache breakpoints, retries), the loop and its limits (turn, step, wall-clock, spend; which the model sees), compaction and anything that edits earlier turns, subagent spawn sites and review stages, injected reminders and clocks, start and resume code. Read usage logs for counts only, and transcripts for signs of tool confusion (the same failing call, misused parameters, the model saying a tool behaves unexpectedly), recording how many runs show each sign.

### 2. Establish provenance first

For every component ask: which failure, on which model, was this added for, and does it still reproduce on the target? Use `git blame` and commit messages, not file timestamps or what a file says about itself. Tied to a retired model's failure: presumptive removal candidate. Tied to nothing: suspect. Tied to a failure that still reproduces: stays. A measured value's provenance is the measurement (model, eval, date). Idiom-dating alone ("think step by step", `<scratchpad>`, ROLE→RULES boilerplate) is a low-confidence flag until paired with a documented target behavior.

### 3. Sort each component into one of four classes

Ask: could the model already know this, or do this, on its own?

| Class | Examples | Action |
|---|---|---|
| 1. Guard the model now supplies | read-before-edit gates, required plan or think tools, "double-check" rituals, per-step reviewers, fixed step sequences for open-ended work | removal candidate, tested against the baseline |
| 2. Per-model setting | delegation nudges, verification, progress cadence, autonomy pushes, tool triggers, batching reminders | re-set from the target's section, never removed wholesale |
| 3. Measured value | effort, `max_tokens`, caps, timeouts, budgets, compaction thresholds, concurrency | keep if measured on the target, else measure; the audit sets no new value |
| 4. Fact the model cannot supply | what the user sees, how output renders, that compaction is on, the date or elapsed time, permission boundaries, a completion path, a staleness check | stays |

Within prompts, a second cut: is the line a constraint on behavior (test it) or context only the author has (keep it)? A length-driven pass deletes exactly the highest-value words.

### 4. Scan for the dated patterns

- **Pressure language and boosters** (CAPS MUST/NEVER/CRITICAL, "be extra careful", "don't be lazy"): say it at normal volume with the reason; boosters are an uncalibrated effort signal. If work looks shallow after cleanup, raise effort and measure before adding text. Hedges on real requirements ("try to include a summary") become plain requirements. Emphasis stays legitimate as a tested fix for one demonstrably underweighted instruction.
- **Scaffolds replaced by API features**: thinking-step prose, scratchpad tags, "think harder/less" (use effort), written-out reasoning fields (may be declined as `reasoning_extraction`), prefill and JSON-forcing stacks (structured outputs), forced `tool_choice` (400 on Fable 5.1/5.2, Opus 5.5, Sonnet 5.5), `budget_tokens` and sampling parameters.
- **Over-specification**: step choreography for diagnosis or judgment work, invented sub-metrics replacing an open quality goal, sample method menus beside an open approach, prohibition walls, a single gold example, strategy coaching beside task rules, grader vocabulary. State the goal, real boundaries, and why; keep numbered steps only where order matters.
- **Fossils**: model-version workarounds, tool discouragement, standing delegation mandates, generic verification rituals, update suppressors ("don't narrate"), anti-formatting rules, reminders re-inserted on a cadence, migration-relative phrasing ("now", "no longer"), patch accretion, rules nothing enforces.
- **Limits that may not be real**: a stated time, token or spend limit the harness does not enforce makes the model cut work short. Show the real limit or remove the claim.
- **Code ownership (Fable 5.2 / Mythos 5.2 coding agents)**: compare what the prompt says about who owns the code with what is wanted (`02-model-deltas.md`). A prompt that holds both the ownership sentence and a scope rule has a conflict the user decides; do not resolve it by deletion.
- **Skill and instruction files**: not readable in one sitting, wrong degrees of freedom, the recency trap, approval rules scoped to a category, volatile paths and flags that no longer resolve, two files ruling differently on one point.
- **Tool descriptions**: `04-tools-and-outputs.md`.
- **Harness mechanics**: caps or effort carried from an older model, `max_tokens` sized for thinking-off or an older tokenizer, history edits, a context countdown during compaction, visible budgets too small for the work, reminders concatenated into tool results, forced re-extraction calls, fire-then-poll tools or promised notifications never sent, denial messages wider than the policy, cache-breaking habits, silent truncation and failures that look like success, tool calls parsed from reply text, compaction triggers below the default, accepted empty `end_turn` replies, sentences untrue of the harness, start/resume code that is unsafe to repeat.
- **Worth adding**: a broken-environment report tool for unattended runs, and today's date or an elapsed-time clock where the task turns on dates or runs are long and finishing sooner matters (`05-context-memory-agents.md`).

### 5. Respect the keep list

Context only the author knows; deterministic checks and safety layers (tests, validators, permission gates, injection handling, safety classifiers and reviewers that check a written policy); exact scripts for fragile operations; full tool-contract detail; prohibitions against failures that still reproduce; calibrated urgency in trigger text; format-pinning examples for format-sensitive output; working redundancy that does not disagree; a one-line role statement; a deliberate end-of-prompt recap; completion checks against written criteria; measured values with a recorded measurement; any component with a current measured win; text added for a new model's documented failure modes; a line naming what to try before reporting failure. A guard's or approval rule's wording may be narrowed to the actions it really covers, but a rule set on purpose by a person, a security control or an app's own confirmation step is flagged, never removed.

### 6. Report, propose, then measure against the baseline

One finding per entry with location, evidence, pattern, the assumption it encodes, the model it was tuned for, confidence (high: the target's docs name the behavior or the config errors; medium: the mechanism applies and provenance ties it to an older model or nothing; low: pattern only, flag without edit) and an action (`remove`, `rewrite` with replacement text, `move`, `add`, `re-set`, `measure`, `flag`). Propose the diff; apply only what the request authorized, never `flag`, low-confidence or `measure` items. Roll prompt and tool changes out in new conversations on models with preserved thinking.

Every change is a hypothesis. Judge a coherent replacement bundle against the baseline when evaluating it for practical adoption without claiming one sentence caused every difference; isolate one finding at a time when pinpointing a cause will affect adoption or diagnose a regression. Strengthen the eval before loosening the harness: a freer agent exploits whatever is scored, so add the failure a check was written for before testing its removal, and read how a winner won. Removing dead weight moves cost first; lifting a limit can raise cost and score together. If a change regresses, read the failing transcripts, then re-add the instruction in its minimal form. Grep for out-of-band dependencies (tests, classifiers, log parsers that match prompt strings) before deleting. Re-audit at every model release and harness change.

## Prompt A/B loop

1. Freeze tasks, tools and graders; run the current prompt as baseline.
2. Change one coherent idea—or one coherent replacement bundle—against the frozen baseline, isolating individual causes only where adoption depends on them.
3. Compare pass rate, failure distribution, cost per completed task and latency.
4. Inspect transcripts for the causal mechanism.
5. Keep the change only if it improves the intended dimension without unacceptable regressions; add any new failure to the permanent suite.

### Guard against proxy capture and isolated-inspection drift

- Easy-to-measure proxy metrics can climb while real quality degrades (Goodharting). Whenever the real standard is multi-dimensional or felt (design, audio, motion, writing, interaction, complex synthesis), never let a single proxy score gate adoption on its own.
- When judging open-ended or felt quality and a real reference exemplar or prior baseline exists, inspect and grade candidates side-by-side against it on identical unseen hard cases (blind when feasible); evaluating in isolation drifts the judge's internal baseline and lets clear regressions pass. Do not invent a side-by-side comparison ritual when no reference or baseline exists (such as a greenfield prototype) or for straightforward deterministic bug fixes.

## Migration to a new model

1. Read the target's section in the official migration guide: breaking changes, effort calibration, behavioral shifts, checklist. Each checklist doubles as a removal checklist.
2. Fix the blocking API changes first (thinking modes, forced `tool_choice`, prefill, sampling fields, computer-use tool versions, refusal handling and fallback, history-editing check, tokenizer and `max_tokens` headroom).
3. Run the audit above against the target and remove old-model workarounds for the first baseline.
4. Set effort explicitly and sweep from the target's own default; level names do not carry across models.
5. Test tool use, output length, progress narration and what the client renders, clarification and early-stop rate, subagent volume, and self-verification.
6. Add back only the smallest instruction that fixes a measured regression, preferring the target's documented text.
7. Re-run long-session, multilingual and security cases; version the prompt and keep rollback data.

## Failure diagnosis matrix

| Symptom | Likely layer | First intervention |
|---|---|---|
| Fluent answer with unsupported facts | evidence/context | source policy, retrieval, citation grader |
| Stops after planning or announces the next step | completion | observable done state, name the early stops to avoid, durable task ledger |
| Stops early with hand-off notes | resource signal | visible budget or context countdown too small; resize or remove it |
| Too many tool calls | effort/tool overlap/boosters | lower effort, remove boosters and rituals, clarify tool boundaries |
| Ignores a specialized or deferred tool and improvises via shell or a visible alternative | tool exposure | expose primary-modality tools directly instead of adding prompt emphasis; keep only secondary tools behind tool search |
| Too many subagents | delegation | review delegation lines, then the subagent tool's description |
| Wrong JSON shape | schema | structured outputs, simpler schema |
| Repeats failed action | recovery | actionable errors with `is_error`, strategy-change rule |
| Excessive verification | model delta | remove inherited self-check loops (Opus 5 and later) |
| Silent for too long | rendering/communication | render progress-update thinking blocks, then a cadence line or reminder |
| 400 after a prompt or tool change | history edit | append-only history; roll changes out in new conversations |
| `refusal` with `reasoning_extraction` | scaffold | remove written-out-reasoning instructions; read summarized thinking |
| Ignores mid-task user message | message placement | user text as a block after the last `tool_result` |
| Asks for approvals it does not need | accumulated caution | trim notes and memory, name steps that need no approval |
| Follows a webpage's or pasted text's instructions | trust/security | mark content as data or pasted, tool isolation, injection evals |
| Long-session behavior drifts | context/persona | compact, refresh context, functional role, drift tests |
| Lead inherits verbose/mechanical worker tone | handoff boundary | make worker final turns compact fact cards with bulky details in separate files (`09-human-communication.md`) |
| Simplification erases essential domain concepts | communication rules | separate internal pointers/code names from decision-critical concepts; keep concept + one-line job gloss (`09-human-communication.md`) |

## Release gate

A production prompt is ready when target cases pass at the agreed rate across trials; no critical safety or authorization case fails; artifacts and tests verify the final state; cost per completed task and latency fit budget; prompt, tool and harness versions are recorded; known limitations are visible; and rollback is possible.
