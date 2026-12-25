# Context, memory, Claude Code, and long-running agents

## Structure has a "goldilocks" zone that moves with the model

Harness structure (rules, fixed steps, review stages, narrow tools, delegation mandates, budgets) is added to patch a model's limits. As models improve, the same structure starts to over-constrain: Anthropic's support-desk benchmark measured a "look it up again" ritual at +23% cost, a per-tool-call reviewer at +89%, mandatory delegation at +55% and a "be extra careful" booster at +11%, none improving accuracy, while a visible budget too small for the work cut late-shift resolution from 100% to 41%. Treat every piece of structure as a per-model artifact: name the failure and model it was added for, and re-check it at each model release (`07-evals-and-migration.md`, Harness and prompt audit).

## Optimize signal, not context size

The context window is a finite working set. Include the smallest set of high-authority tokens that lets the model choose the right action. More context can reduce performance through distraction, contradiction and stale state. Prioritize the current objective and completion state, authoritative instructions, relevant repository or domain state, recent tool results needed for the next decision, applicable current memory, and examples only when they disambiguate behavior. Retrieve just in time rather than pre-fetching large context before work starts.

## Long-document pattern

- Put documents first and the final task near the end.
- Tag documents and preserve source metadata; keep quoted evidence distinct from instructions.
- Remove duplicate versions and clearly mark superseded material.
- When a user pastes outside content (an email, a page) into a message, wrap it in tags marking it as pasted so instructions inside it are not taken as the user's.

## Compaction, history and resource signals

- **Prefer one continuous session with server-side compaction** over context resets, session rotation or fixed sprint loops that re-plan at every boundary; each reset throws away working state. Keep the spec or plan step, not the execution choreography.
- **Do not compact early.** A trigger below the API default costs an extra summarization call each time and can drop something needed later; a trigger close to the fixed part of each request (system prompt, tools, re-sent summary) compacts every few turns.
- **Do not show a remaining-context countdown while the harness compacts.** The model may treat it as a hard stop and wrap up early. Say once that compaction is on. A token limit the model should plan around is a different case: use a task budget where supported, sized from the 99th percentile of spend without one.
- **Keep the history append-only.** On models with preserved thinking, rewriting the system prompt, editing `tools`, deleting a per-turn reminder, or splicing a summary in while replaying later turns invalidates thinking blocks (`02-model-deltas.md`). Use mid-conversation system messages, `tool_addition`/`tool_removal`, server-side compaction or context editing.
- **Show the limits that are real.** The model cannot plan around a limit it cannot see. Show real wall-clock and token limits it should plan around and say whether to finish quickly or use the resources available. Keep hard limits (timeouts, spend caps) as backstops, sized from measurement, not as the signal; record a run that hits one as "capped", not failed or finished.
- **Elapsed time** helps long and multi-agent runs where finishing sooner matters: show each agent (lead and subagents) seconds elapsed since the run started, from one shared start, appended to the newest message on new turns, never by rewriting `system` or an earlier message. With a known target, show it as a budget (`elapsed 340s / 1200s`); without one, show elapsed time and say once that time matters. Opus 5.5 paces itself and parallelizes more with it; check quality, since it may verify a little less under time pressure. Where the target model reads harness text after tool results as possible injection (Sonnet 5.5 in interactive sessions), limit the clock to unattended runs.
- **Budgets the model sees change its behavior.** One too small makes it decline, scope down or stop with hand-off notes that nothing picks up. Size budgets per task from measurement, give the harness a way to resume a stopped run or subagent, and on Fable 5.2 test without a large budget written into the prompt.
- A durable state file still matters across compaction: a task ledger (done, next, blocked, evidence), decisions, test status, changed files, open assumptions. A periodic reminder that asks the model to keep that file current is not a countdown; judge it by whether transcripts show early wrap-ups, not by pattern.

## Memory hygiene

Write memory as reusable knowledge, not a transcript. One lesson or fact per item, with scope and provenance; update or delete entries that became false; merge duplicates; separate stable facts from temporary task state; do not treat a stored value as proof it is fresh.

Caution accumulates. Notes and memories collect cautions over time, some written by the model itself, and current models follow them closely: Fable 5.2 asks for approvals it does not need when they pile up, mostly in multi-agent setups. Remove cautions whose reason no longer holds, write each surviving rule with its scope and reason, and name the routine steps that need no approval. If a system is already stuck, consider restarting it with memory and notes trimmed, keeping a copy.

## Claude Code instructions

`CLAUDE.md`, rules and auto memory provide context; they are not enforcement. Keep project instructions concise, specific and current; keep the always-loaded file under roughly 200 lines and move detailed workflows into skills or referenced files. Use hooks, tests, permissions and sandboxing for limits that must hold even when the model is wrong. When the model keeps missing a rule, see "Start from actual behavior, delivered inputs, and provenance" in `SKILL.md`. Confirm what actually loaded with `/context` or configuration diagnostics; `/doctor prompt-audit` runs Anthropic's prompt audit over Claude Code instruction files.

## Skills

Keep `SKILL.md` a routing and workflow layer readable in one sitting; put variants, schemas, examples and long references in separate files loaded on demand. The description is the trigger: state what the skill does and when it should activate, in intent categories rather than an ever-growing list of example phrasings.

Audit skill text like any prompt: no explanation of what the model already knows; exact commands only for fragile operations and prose heuristics for judgment; no rule encoding one session's stumble (would it have helped most recent sessions?); no past-tense incident narratives or pinned model names as the rule's authority; one home per fact; approval rules that name the actions they cover and why, rather than a category ("anything that affects others"); paths and commands that still resolve.

## Subagents and multi-agent work

Current models manage context and delegate without being told. Across several enterprise deployments, one agent using skills to load what it needs often beat a pre-defined team of specialist subagents.

- Tell the model when delegation pays (separable pieces named up front, narrow handoffs with a compact result back, pieces big enough to repay a subagent's start-up reading) and when to work directly. Do not mandate delegation and do not ban it.
- Let the model divide work by the context each part needs; avoid fixed roles that mirror an org chart, a router over per-team specialists, or specialists that run one after another over the same data. Fold a specialist's procedure into a skill and its actions into tools; keep a subagent for measured context-size degradation, parallel work with disposable context, conflicting domain instructions, or narrower permissions.
- Have the lead call a kept subagent as a tool that returns a compact result, so the lead keeps the conversation. Let the lead resume a stopped subagent instead of starting a fresh one that redoes the work.
- A spawn ceiling belongs in code, not prose, and a delegation policy written only in the lead's prompt never reaches a subagent's own loop.
- Delegation volume is model-specific: Opus 5 delegates readily, Fable 5.1 benefits from frequent asynchronous delegation, Fable 5.2 delegates as much as the harness invites. Re-set delegation lines from the target's section (`02-model-deltas.md`).
- Multi-agent pays for breadth-first research, independent workstreams, work larger than one context, or—as one option when iterative patching over an existing scaffold hits a plateau—an isolated fresh exploration cut off from prior implementation while keeping the real standard and any relevant failure modes or environment constraints (`Skill(dispatching)`). When the work is one dependent chain or fits one context, an orchestrator pays for a plan, a handoff and a merge that one model gets for free. Measure tokens: multi-agent can use many times the tokens of a single loop.

## Long-running and unattended work

Give the goal, the reasons behind it, what done looks like and how to check it, then let the model choose the steps. Prescribe order only where it truly matters (a destructive or auth sequence, an audited process, a person's decision gate).

- **Verify once, at the end, against written criteria.** Current models (from Opus 5) check their own work unprompted, so "double-check" rituals and per-stage reviewers mostly add cost. Run a completion check on finished work, deterministic where possible (tests, validators) or one grader call, send specific failures back, and limit retries. Safety and permission checks stay where they run.
- **Treat a text-only end of turn as a report, not completion** in unattended loops. Keep the task list in a file or tool the model updates; if a turn ends with open items and no stated blocker, send a short message naming them; wait for background commands and subagents it started—watching process exit or a liveness heartbeat rather than only expected output strings so silent kills do not stall the loop indefinitely; stop after two or three automatic continuations so a stuck run ends and can be reviewed.
- **Name the early stops to avoid** (a summary that announces the next step instead of taking it, an offer to continue, a list of non-blocking decisions, "good place to report") rather than "keep going" boosters, and keep required approvals. A line naming what to try before reporting failure ("run it and read the error first") stays.
- **Give unattended agents a broken-environment report tool** (`04-tools-and-outputs.md`); reports go where a person reads them and feed the next audit.
- **Make start and resume steps safe to repeat.** Code that runs on start, resume or after compaction should not append duplicate notes, overwrite newer work, create a second branch or row, or re-inject text already in the conversation.
- **Leave a resumable state** at each stop: completed work with evidence, what remains, the current blocker, the exact next action, and any unverified claims.

## Security and containment

Do not depend on a vigilant model or repeated permission prompts alone. Bound the blast radius with sandboxes, filesystem isolation, network allowlists, read-only or proxied credentials and scoped tools. External content can carry prompt injection even through a legitimate connector. Rising capability makes a purely behavioral guardrail less safe, not more: add the structural boundary and keep the behavioral layer.
