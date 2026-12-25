# Current model deltas

Apply the common core first, then only the delta for the actual target model. The per-model deltas below cover the **Claude 5 family** (checked 2026-12-09 against the official `claude-api` skill `shared/model-migration.md`, `shared/models.md`, and per-model prompting guides). For Gemini, GPT/Codex, or other models, keep the common core and verify current provider docs and host tool-surface mechanics (such as MCP deferred-tool search, thinking controls, and caching) instead of transferring Claude-specific deltas. Exact IDs, prices, betas and platform availability move fastest: re-check the live page before quoting one to a user or emitting API code.

A model's section is layered: Opus 5.5 builds on Opus 5, Sonnet 5.5 on Sonnet 5, Fable 5.2 on Fable 5.1. Read the target's section and the base it names.

## At a glance

| Model | Context / max out | Default effort | Thinking off? | Forced `tool_choice` | History-edit check |
|---|---|---|---|---|---|
| Fable 5.2 / Mythos 5.2 | 1M / 128K | high | no (always on) | 400 | 400 for every account |
| Opus 5.5 | 1M / 128K | medium | no (always on) | 400 | may or may not 400 |
| Sonnet 5.5 | 1M / 128K | high (recalibrated) | `between_tools` at ≤ high; `disabled` 400s | 400 | may or may not 400 |
| Haiku 5.5 | 1M / 128K | medium | `disabled` at ≤ high | accepted, skips thinking | may or may not 400 |
| Opus 5 | 1M / 128K | high | `disabled` at ≤ high | accepted | not run |
| Sonnet 5 | 1M / 128K | high | `disabled` | accepted | not run |
| Fable 5 / Mythos 5 | 1M / 128K | high | no | accepted | not run |

"May or may not 400" means: with `thinking.block_binding.prefix_mismatch_behavior` unset the result is not guaranteed (on Bedrock and Vertex it depends on when the account first used Claude there), and with no 400 the model reads stale thinking. Treat both outcomes as possible. Prefill and non-default sampling parameters return 400 on every model in this table.

## Mechanics shared by the 5.1-and-later models

These came with Fable 5.1 and now apply to Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5. They change what a harness may do, not only what a prompt should say.

- **Preserved thinking binds blocks to the conversation.** A thinking block is valid only against the exact `system`, `tools` and earlier messages that preceded it. Rewriting the system prompt mid-session, adding or removing a tool, deleting an injected reminder, pruning an old screenshot, or splicing a summary in while replaying later turns all count as edits. Keep the history append-only: put instruction changes in the newest turn or a mid-conversation `role: "system"` message (turn-scoped with `clear_at` where available), change tools with `tool_addition` / `tool_removal`, and trim with server-side compaction or context editing. Declare every tool a session may need, such as a send-to-user tool, from the first request. Roll new system-prompt text out in new conversations. `"drop_block"` is a stopgap while fixing the edit, not a setting: the model re-thinks and output tokens rise.
- **Blocks are also bound to the model and the account.** A router switch, client retry or refusal fallback to a model that cannot read the blocks runs on without that reasoning. Pass blocks back unchanged, empty ones included; do not strip them yourself.
- **Text between tool calls comes back as progress-update `thinking` blocks**, empty under the default `display: "omitted"`. A client that renders only `text` looks silent. Set `display: "updates"` (or `"summarized"`) and render the non-empty blocks before the `tool_use` they precede.
- **Reasoning-extraction declines.** Fable 5/5.1/5.2, Opus 5/5.5, Sonnet 5.5 and Haiku 5.5 may return `stop_reason: "refusal"` with category `reasoning_extraction` when a prompt, skill, tool schema or output field asks the model to write its internal reasoning into the response. Server-side fallback does not retry that category. Remove the instruction and read `display: "summarized"` blocks; a short explanation of the answer or a summary of actions taken is still fine.
- **Effort is the thinking control.** Lower effort before adding "think less" prose; it cuts thinking, cost and latency more reliably. Change effort for one turn with a per-message effort change (beta), which keeps the prompt cache; a new top-level `effort` value restarts it. Size `max_tokens` for thinking plus reply (64K is a reasonable start for long agentic coding turns); a small cap can now end with `stop_reason: "max_tokens"` after a thinking block and before any text.
- **Mid-turn user text belongs in a user turn.** Put text the user typed mid-task as a text block after the last `tool_result`, never inside a `tool_result`, and keep harness notices in a separate system message. Sonnet 5.5 and Haiku 5.5 can treat user words found inside or right after a tool result as possible prompt injection.

## Fable 5.2 and Mythos 5.2

The most capable model open to all customers ($8 / $40 per MTok). Mythos 5.2 is the same model for verified organizations. Anthropic still recommends starting most workloads on Opus 5.5 and moving here when evals at higher effort fall short.

**Breaking versus Fable 5.1:** the history-editing check returns 400 for every account unless `"drop_block"` is set, so a harness that passed on Fable 5.1 can fail here; no earlier model reads its thinking blocks; `computer_20251124` returns 400 outside Bedrock; a Fable 5.2 executor accepts only a Fable 5.2 / Mythos 5.2 advisor. A 30-day retention requirement applies, as on Fable 5.1.

**Effort.** Default `high`; set it explicitly and re-sweep at `medium` and `xhigh`. `low` suits fast subagents and well-specified work; `medium` interactive coding and chat; `high` hard and long unattended work; `xhigh` only with a measured gain. At `high` and above it thinks before almost every reply, a greeting included, so use a lower level for easy turns. Effort barely changes reply length; use the prompt for length and tone.

**Behavioral shifts to check before adding text.** Work in this order: set effort; remove what "review earlier instructions" below names; run the longest real tasks and note each behavior; add the matching text one change at a time, measuring its effect and token cost.

- **Thinking-less prose does nothing at `medium` and above.** A line such as "answer directly without deliberating" no longer stops thinking. Remove it and lower effort.
- **Early stops.** On long multistep work it can end a turn with a list of what remains, an offer to continue, or a stop at an ordinary obstacle, more often at `low` and `medium`. The official finishing-work text (under a `# Finishing work` heading) separates ordinary obstacles, which it should work through, from deliberate blockers, which it leaves alone and reports. It halved sessions ending with doable work left in Anthropic's replay, raised output tokens about 30%, and did not stop "list what remains, then stop" endings. Add it only where the stop shows up, or for agentic work at `low`/`medium`; keep confirmation for risky actions.
- **Who owns the code (coding agents only).** With nothing said, or with the code framed as someone else's, it tends to add to the existing structure, even duplicating code, and to report nearby problems instead of fixing them. The ownership sentence ("You are the owner and long-term maintainer of this codebase, and its design is up to you.") made it consolidate duplicated code in about 75% of runs versus under 10%, raised output tokens about 70-80%, and brought changes nobody asked for (tests, docs, sometimes changed feature behavior) with closing summaries that omitted small changes. Leave it out where the user owns the code and wants minimal change; a scope rule elsewhere in the prompt does not cancel it, so a prompt holding both has a conflict for the user to decide. Review the diff, not only the summary.
- **Quiet long turns.** First make the client receive progress-update blocks. If users still hear too little: a harness counter that, after several silent tool steps, appends a turn-scoped system reminder (never delete earlier copies); an opening-line-plus-recap instruction for human-in-the-loop work (about +20% output tokens); or, without mid-conversation system messages, a "one-line update every few tool calls" line.
- **Subagent volume depends on the harness.** With a minimal subagent tool it rarely delegates; where prompts invite delegation it delegates readily, and at `xhigh`/`max` it used subagents to review its own work. Review delegation lines first. Only if it still over-delegates, rewrite the subagent tool's description to lead with what a subagent costs, when it pays, and how to brief one; a longer cost-focused description roughly halved subagent count at `high`.
- **Caution piles up.** It follows cautions carried in memory, notes and instruction files closely, so it may ask for approvals it does not need, mostly in multi-agent setups. Remove stale notes; name the routine steps that need no approval; narrow validation gates such as "stop at the first error"; write the exception into the rule ("ask before deleting files" rather than "never delete files", since it reads "never" as absolute); keep the application's own confirmation step.
- **Review instructions written for earlier models:** delegation pushes; a token budget written into the prompt (removing a large one lowered cost at equal performance at `high`/`xhigh`; API task budgets were not covered by that test); harness code that edits earlier turns; the "treat that answer as done" lines (they cut follow-up thinking but make it far less likely to point out an earlier mistake); hard style rules such as word caps per sentence, which it follows closely enough to make prose choppy.
- **Reports.** Readers of a final report usually have not seen the tool calls. The official `# Communicating clearly` text (low-context reader, key points first, no coined terms, short sentences) made reports less dense.

## Opus 5.5

The default model and default Opus migration target ($4 / $20; cache reads $0.20, a deeper discount than Opus 5's, so a cache miss costs relatively more). It finishes the same task in fewer tokens and generates output over 30% faster than Opus 5. Existing Opus 5 prompts work as a starting point.

**Breaking versus Opus 5:** thinking cannot be disabled (`disabled` and `budget_tokens` both 400 at every effort); forced `tool_choice` 400s (use `auto`, a prompt that says when the tool applies, `strict: true`, and a check that the call happened; or structured outputs for extraction); thinking blocks are tied to model and conversation; computer use needs `computer_toolset_20260801` on the Claude API and Google Cloud.

**Effort.** Default `medium`, one level below Opus 5's `high`, and levels do not map 1:1: `medium` on Opus 5.5 exceeded Opus 5 at `high` on coding and knowledge work, and `low` came close on several coding evals at much lower cost. At a given level it thinks more per turn than Opus 5, especially at `xhigh`/`max`. Set effort explicitly, start at `medium`, reserve `xhigh`/`max` for measured gains, and plan timeouts and streaming for longer turns there.

**Behavioral shifts.**

- **Reasoning scaffolds can now be declined.** A prompt that asks it to write its reasoning out, including the reasoning-in-the-response substitute an Opus 5 thinking-off route used, may be declined as `reasoning_extraction`. Remove it. Also re-test the Opus 5 thinking-off mitigation (a sentence before each tool call, say so when no tool fits, no internal XML tags) and delete any rule telling the model not to think.
- **Re-test Opus 5 tuning.** The verbosity, over-verification and scope instructions written for Opus 5 are the named candidates: keep them as the starting point and test each removal on your evals.
- **Elapsed time.** It is highly responsive to time information. In a lead-plus-subagents setup, show the elapsed time against a budget at the end of each message the harness sends back (`elapsed 340s / 1200s`); it paces itself and keeps more agents working in parallel. Without a sensible budget, show elapsed time alone and add one sentence: "Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better." Set the budget somewhat above the time you want spent and tune it on sample tasks. A budget is advisory, so keep the harness timeout; check quality, since under time pressure it may search and verify a little less. A tighter budget mostly adds parallelism; lower effort reduces the work itself.
- **Unattended loops.** Some progress updates end the turn with text (`end_turn`). Treat a text-only end as a report, not proof of completion: keep a task list the model updates, send a short user message naming open items when a turn ends with work open and no stated blocker, wait for background commands or subagents it started, and stop after two or three automatic continuations. The official unattended addition names four early-stop shapes to avoid; add it from the first request, leave it out of human-in-the-loop apps, keep confirmation for risky actions.
- **Progress updates.** Receive the update blocks; give a send-to-user tool, declared at session start, for verbatim mid-turn content; say in the system prompt when user-facing text is wanted.
- **Pasted text.** It resists indirect injection through tool results, pages and screens better than earlier Opus models. To get the same robustness for content a user pasted into their message, wrap each pasted block in opening and closing tags that mark it as pasted.
- **Visual inputs and frontend.** It reads charts, diagrams and screenshots far more precisely without tools, so re-test OCR pre-passes and mandatory crop/zoom steps; keep image tools and high resolution for the densest technical drawings. For frontend work, a vague "avoid a generic AI look" swaps one default for another; name the specific defaults to avoid (cream background, italic accent words in headlines, numbered "01/02/03" labels, monospace labels, pill buttons) and extend the list from what the first result used.

## Sonnet 5.5

Same prices as Sonnet 5 ($2 / $10) except cache reads at $0.10. Strong on multistep agentic coding; for the hardest long-horizon work an Opus model is the better choice.

**Breaking versus Sonnet 5:** `thinking: {type: "disabled"}` returns 400. Try adaptive thinking at `low` first; if the route must stay thinking-off, send `{type: "between_tools"}`, which works only at effort `high` or below, with no other field inside `thinking`, no per-message effort change, and only on Sonnet 5.5 (drop it before a retry to another model). Also: forced `tool_choice` 400s; blocks are tied to model and conversation (`block_binding` needs adaptive thinking); computer use needs the toolset on the Claude API and Google Cloud; the advisor tool rejects Opus 4.6-4.8 and Sonnet 5 / 4.6 advisors.

**Effort.** Default `high`, but levels are recalibrated; re-sweep rather than carrying the Sonnet 5 setting. Start at `medium` for agentic coding and multistep tool use, `low` for chat, generation, classification, extraction and search. From `medium` up it thinks briefly before almost every reply, and a request to think less has almost no effect; lower effort instead. It scored higher at `medium` than Sonnet 5 at `high` on most agentic coding evals at under a fifth of the cost.

**Behavioral shifts.**

- **Remove workarounds for what improved:** refusal steering, tool-call retry shims, "do not be lazy".
- **Tool discouragement is followed literally.** Remove "only use tools when strictly necessary" or "minimize tool calls". Where the product should prefer connected sources, add the official line telling it to search for specifics that may have changed, even when confident.
- **Mid-turn messages.** A harness token countdown after every tool result, per-step harness text, or user text inside a tool result can read as prompt injection. No harness countdown after tool results in interactive sessions; send reminders rarely.
- **Verification at `low`.** It can report a code change done without a check that exercises it. For coding agents at `low`, or when changes are reported done without test or build output, add the official paragraph that requires a real check (tests, type-checker, build, or the changed command) and says which check was not run when none can run.
- **Tolerant tool-call handling.** It occasionally calls `bash` for `Bash` or passes a near-miss parameter name. Accept unambiguous matches, or return `is_error: true` naming the exact expected name.
- **Settled answers in chat.** The "treat that answer as done" line fits chats whose earlier answers do not need re-examining; leave it out of long analyses and agentic tasks.

## Haiku 5.5

The fast, low-cost model for classification, routing, extraction and subagent tasks, and substantially better than Haiku 4.5 at following instructions and running as a subagent.

**Pricing is tiered by prompt length:** $0.10 / $0.50 per MTok when the prompt is 100K tokens or fewer, $0.50 / $2.50 above that (cache reads 0.1x input, 5-minute writes 1.25x, 1-hour writes 2x). A workload that grows into the 1M window changes price as well as size. **A newer tokenizer counts the same text as about 30% more tokens**, so recount prompts against `claude-haiku-5-5` and revisit `max_tokens`, context budgets, compaction thresholds and cost estimates tuned on Haiku 4.5.

**Breaking versus Haiku 4.5:** `budget_tokens` 400s (adaptive only); non-default `temperature`/`top_p`/`top_k` 400 (use structured outputs or enum tools instead of `temperature=0`); prefill 400s; computer use needs the toolset on the Claude API and Google Cloud; editing earlier turns invalidates replayed thinking blocks. Thinking is on by default, so read content blocks by `type` and leave room in `max_tokens` (a `max_tokens: 50` classifier can now stop inside thinking). Safety classifiers can decline, and there is **no server-side fallback**: do not send `fallbacks`.

**Effort is new on the Haiku line.** Levels `low` through `max`, default `medium`. `low` for chat, short tool tasks and simple high-volume work; `medium` for most work including agentic coding; `high` for knowledge work, longer agent tasks and strict instruction following; `xhigh`/`max` only with a measured gain, compared against Sonnet 5.5. `thinking: {type: "disabled"}` is accepted at `high` or below, but then a per-message effort change and `block_binding` both 400. Prompts telling it to answer directly do not stop thinking; lower effort.

**Behavioral shifts.**

- **Search:** give today's date with any search tool; in long prompts or at `low`, add the official paragraph naming which facts to search for (records, office holders, prices, versions, rules, anything "latest"). Avoid blanket always-search rules; one made it search on half the prompts that needed none.
- **JSON output plus your own tools:** with thinking off it may skip a needed tool call. Keep adaptive thinking on for those requests, or add the official "JSON applies to the final answer only" line.
- **Early stops** with a long coding-agent prompt at `low`: add the official keep-working paragraph, or raise effort (`low` → `medium` roughly halved early stops and doubled output tokens).
- **Verification at `low`/`medium`:** the same real-check paragraph as Sonnet 5.5.
- **Empty replies at `xhigh`** in multi-turn chat: check for a reply with no text.
- **Chatbot rule-holding:** the official "rules hold for the whole conversation" line plus `high` effort where instruction following matters most.

## Fable 5.1 and Mythos 5.1

Still served; prefer Fable 5.2 for new work. It introduced the shared mechanics above. Its own tuning differs from 5.2: generic "double-check" lines stay or become the long-running checking cadence its section describes, frequent asynchronous delegation is recommended, it already under-formats (so remove "never use bullets" rules), and stop-early text helps on long unattended runs. Read [Prompting Claude Fable 5.1](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-1) before tuning for it.

## Fable 5 and Mythos 5

Use for the hardest, longest, most ambiguous and most autonomous work when the 5.1/5.2 line is unavailable. Same API surface as Fable 5.1 minus its three breaking changes.

- Give the complete objective, relevant context, authority boundaries and completion checks up front; encourage action inside scope rather than repeated planning or permission-seeking.
- Use brief, high-leverage steering and explain why important constraints exist; do not enumerate every historical failure mode.
- Persist durable state outside the context window; merge, update or delete wrong notes instead of accumulating contradictory guidance.
- Give a continuation rule and a durable progress artifact for long runs, not "work forever".
- Separate internal execution from user communication; report material findings, blockers, decisions and completion.
- Do not ask it to reproduce hidden reasoning; request concise rationales, evidence and verifiable artifacts.

## Opus 5

The base for Opus 5.5's tuning.

- Give the full task specification and let it complete the job end to end. State final-answer length and progress cadence explicitly; it can narrate more and write longer deliverables than earlier Opus models.
- It verifies its own work without being told. Remove "double-check everything" lines and per-step verifier loops; add a narrow check only when an eval shows a real gap.
- Define scope and non-goals; delegate only substantial, separable work.
- Thinking can be disabled at `high` or below; with thinking off it can leak internal XML-like artifacts into visible text.
- For code review that should maximize recall, ask for all supported findings, then filter severity in a separate pass.

## Sonnet 5

The base for Sonnet 5.5's tuning. It scales response length with task complexity, so state style and verbosity where the product needs consistency, preferably with a positive example of the desired density. Give concrete product and frontend direction, or ask it to propose options before implementation. Higher effort makes tool use more agentic; evaluate output quality and call count together.

## Product system prompts versus API prompts

Anthropic publishes snapshots of the claude.ai and app system prompts. They are evidence about product behavior, not an API template; copying them mixes product assumptions into your application.

## Migration

The procedure lives in `07-evals-and-migration.md`. The official per-target checklists in the `claude-api` skill's `shared/model-migration.md` double as removal checklists; take every per-model fact from the target's section there, not from memory.
