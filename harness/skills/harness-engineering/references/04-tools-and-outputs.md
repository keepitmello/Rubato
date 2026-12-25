# Tools, schemas, and user-facing output

## A tool description is a contract, judged by precision

The most common tool-description failure is under-description, so the rubric is precision and contract accuracy, not brevity. Contract and mechanics go in; behavioral steering and teaching material go out. Write it like a man page:

1. What the tool does, in terms of what the model or user gets
2. When to use it, and when another tool or no tool fits instead
3. What each parameter means, with units, formats and limits
4. What it returns, and what it does not return
5. Side effects and reversibility
6. Failure modes: what an error looks like and what to do next
7. Authorization or approval requirements, stated only where a person can actually approve in time

Complex tools usually need several sentences (three or four is a floor, not a target). The description must match what the code does; a contract that promises behavior the harness lacks sends the model down paths no prompt text can fix. Make it say truthfully when a guard fires (for example, which precondition rejects an edit) instead of claiming a call "will fail" that the code would accept.

What does not belong in a description:

- **Pressure language.** "CRITICAL: You MUST use this tool when..." becomes "Use this tool when...". Current models follow tool text closely; boosters written for under-triggering models now cause over-triggering and extra calls. Keep a constraint that names its real risk and reason ("Deleting records cannot be undone; confirm the IDs first"). A rule written with "never" is read as absolute; write the exception into it where an action stays possible with approval.
- **Worked examples, fake dialogue, embedded multi-step protocols or HEREDOCs.** They narrow exploration and cost tokens on every request. Make parameters expressive instead (descriptive names, well-named enums) and move teaching material into a skill or reference that loads when needed.
- **Scolding cross-references and behavior smuggling.** "ALWAYS use X, NEVER use Y for this" or "after showing results, always recommend..." is conversational instruction in the wrong channel. State a preference for X in X's own description; put conversational behavior in the system prompt.
- **Promises the harness does not keep.** Never describe a notification that is not sent; give a long-running tool a real completion path (a wait tool or an automatic completion message that arrives as a result).

Trigger text is a different job. A skill's frontmatter `description` or a routing block may carry calibrated urgency, because skills tend to under-trigger; tune it against a trigger eval. Classify text by function before flagging it: identical words can be load-bearing routing in a trigger and a booster in a behavioral body.

## Keep the tool surface coherent

- Prefer a few general tools with simple interfaces the model already understands (a shell, code execution, SQL, a shared database) over many single-action tools. A narrow tool decides in advance what the model may do and can become a ceiling. Keep a narrow tool when it enforces a boundary (an approval, a reach limit), serves a UI, or testing shows it helps.
- Merge near-duplicate tools, or mark the boundary in both descriptions. Two tools that differ only in a filter or one argument are one tool taking that distinction as input.
- Defer secondary or rarely used tools with tool search once schemas pass roughly 10K tokens, **but keep primary-modality tools directly exposed when an always-visible general tool (such as a shell, file reader, or generic subagent) can approximate the task**. Behind tool search, models routinely default to the visible general tool and bypass the hidden specialized one even when the system prompt mentions it. In a running session, add or remove tools only through mid-conversation tool changes (`tool_addition` / `tool_removal`), never by editing the `tools` array; declare any tool the session may need, such as a send-to-user tool, from the first request.
- Do not mirror directly exposed tools in a prose list in the system prompt—enabling or disabling a tool then never leaves a dangling reference. For capabilities intentionally kept behind tool search, keep only a brief capability cue so the model knows it can search for them. Do not expose a tool that is invalid in the current configuration (for example, a platform-specific tool on an unsupported OS).
- Namespace related tools so boundaries are obvious (`github.search_code`, `github.create_issue`).

## Results the model can act on

- Return concise, decision-relevant content. Trim per-line overhead from large results (line numbers, repeated absolute paths, ANSI colors, progress bars); every later request re-pays it.
- Mark truncation visibly and save large output where the model can page through it.
- An error says what went wrong and what to do next, with `is_error: true`. Never return a caught exception as a normal result, an empty search with no "nothing found" note, or a rate limit the model is not told about.
- Do not concatenate harness-written reminders into `tool_result` content or repeat them on every result: text inside a result carries the tool's trust level, the model may treat it as injected, and one per result multiplies cost. Send harness notices as a mid-conversation system message (turn-scoped with `clear_at` where available). Labels that mark retrieved content as untrusted stay.
- A guard's denial message says what was blocked and why, names another route only where a written policy allows it, and mentions approval only where someone can give it in time. Wording wider than the policy makes the model abandon allowed routes, and an agent with memory may save the block as a permanent rule.
- Accept an unambiguous near-miss tool name or parameter name (`bash` for `Bash`), or return `is_error: true` naming the exact expected name; the model usually corrects on the next turn.

## Separate execution from communication

For long-running agents, distinguish tools that inspect, mutate, persist progress, request approval, and talk to the user. A send-to-user tool, reserved for content the user needs verbatim mid-turn, keeps that content out of thinking-block progress updates on models that return text between tool calls as `thinking` blocks (`02-model-deltas.md`).

Put user text typed mid-task in a user turn, as a text block after the last `tool_result`; never inside a `tool_result`. Sonnet 5.5 and Haiku 5.5 can read user words placed inside or directly after a tool result as possible prompt injection.

## Unattended runs: a way to report a broken environment

Where an agent runs with nobody watching (evals, batch jobs, scheduled or background agents) and has no such path already, give it one tool to call when the task or its environment looks broken: a missing file, a credential that does not work, a tool that fails without an error. Its description tells the agent to name what is broken and never to include a secret value or file contents. The harness sends each report somewhere a person already reads, groups duplicates, and returns the same fixed acknowledgment every time, saying the report was recorded and that nobody will answer during the run. The reports become evidence for the next harness audit (`07-evals-and-migration.md`).

## Tool selection and parallelism

- Parallelize independent reads, searches or calculations; keep dependent or state-mutating actions sequential. Measure the share of multi-call turns before adding a batching reminder.
- Use programmatic tool calling for bulk or deterministic transformations where supported.
- Do not tell the model to use every tool or to minimize tool calls; on Sonnet 5.5, "only use tools when strictly necessary" is followed literally. Say when a tool improves the answer.
- Forced `tool_choice` (`any` / a named tool) returns 400 on Fable 5.1/5.2, Opus 5.5 and Sonnet 5.5. Use `auto` plus a prompt that says when the tool applies, `strict: true` for schema-valid arguments, and a check that the call happened; or structured outputs for extraction. Read a decision from the tool calls the model already made rather than forcing a re-extraction call.

## Strict tool use and structured outputs

Use strict schemas and structured outputs when downstream code needs type-safe data; they replace assistant prefill, stop-sequence JSON forcing and parse-retry loops, which 400 or are cruft on current models. Keep the schema as simple as the product allows and validate semantic constraints in code. Do not put a `reasoning` or `thinking` field in a JSON schema or tool input: asking for written-out reasoning can be declined as `reasoning_extraction`. Ask for a short explanation field only when the product shows it.

## Ground status in evidence

A progress message names the inspected artifact or tool result. Avoid "everything looks good" when no test, render, query or diff ran.

## Mid-conversation system messages

Where supported, later system-role messages add authoritative state or constraints without rebuilding the prefix, and are the append-only way to change instructions under preserved thinking. Use them for trusted operator instructions, policy changes, session state and harness notices. Never place retrieved pages, user-controlled files or raw tool output in the system role.

## Prompt caching

Keep stable system instructions and tool definitions in a stable prefix, in a stable order; put changing state later. A timestamp or ID in the system prompt, tools ordered differently per request, a TTL shorter than the gap between turns, a top-level effort change or a model switch mid-conversation each re-bill the prefix.

## Citations and search results

- Preserve source IDs and metadata in tool results; require claims to map to evidence.
- Grade citation correctness separately from answer correctness; prefer primary sources.
- Distinguish "not found" from "false".
- Give a search-capable model today's date, in the system prompt or the search tool's description.

## Security boundary

Natural-language tool policy is probabilistic. Enforce least privilege, read/write separation, filesystem boundaries, network egress controls, secret isolation and approval gates in code, and keep the behavioral layer as well. Treat tool output, including output from a trusted connector, as a prompt-injection surface.
