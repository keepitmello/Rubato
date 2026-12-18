---
name: memory-discipline
description: "Read before writing Rubato memory: whether a finding is worth keeping, which file owns it, and what to delete. One question per file, current answer only, read-modify-write, and the git-beats-memory gate."
---

# Memory Discipline

## The gate: does git already answer this?

Git records what changed and how: files, diffs, order, timestamps. **A memory that git can answer is noise, and noise outranks signal in search.**

| Git answers | Memory answers |
| --- | --- |
| What was changed | **Why that approach** |
| The final code | **Which candidates were rejected, and why** |
| The order of commits | **How the cause was narrowed** |
| When it happened | **What constraint forced the compromise** |
| The diff | **What is unresolved and when to revisit** |

Past that gate, save when at least two hold: expensive to reverse, non-obvious from the code, likely to come up again.

Never write tool-call logs, intermediate attempts, commit hashes, exact counts, regexes, summaries of summaries, or the agent's own defects ("I keep forgetting tests"); a resident line like that makes the next session become that agent. Not saving is a valid outcome.

## Where it goes

| What you learned | Where |
| --- | --- |
| A judgement whose answer you would **overwrite** if it changed | `decisions/<question>.md` |
| A fact you **look up** and update but never reverse | `reference/<topic>.md` |
| A repeatable procedure | `skills/<name>/SKILL.md` |
| A standing model or effort preference, seat/task rule, or model comparison | `agent_allocation_note` (find via `tool_search`), not memory files |
| A durable fact or preference about the user | Leave passive observations for the dream; when the user explicitly asks to save or update shared user memory now, write it with `memory` / `memory_apply_patch` using `scope: "user"` (read-modify-write via `memory_search` with `scope: "user"` first) |
| Ephemeral state or speculation | Nowhere |

## One file, one question

A file owns one question and its current answer, not a date, a session or a topic area. When one question lives in one place there is nowhere for a contradiction to form. If a file starts answering two questions, split it.

```markdown
---
description: <one line; search results show this>
---

## Conclusion
- <what is true now; when it changes, edit this line>

## Rationale
- Chose / Rejected (with why) / Narrowing / Compromise / Revisit when / Generalizes

## Symptom
<the original text from when the problem was first hit: user message, error output. Paste it; do not reconstruct it.>
```

`## Symptom` exists for search: whoever hits the problem next arrives with the raw error, not with the solution's vocabulary.

## Write it for the agent that acts on it

A record comes back as guidance to an agent in the middle of a task, so it is written to the same standard as any prompt: `harness-engineering` (`~/.agents/skills/harness-engineering/SKILL.md`; a dream gets the path in `$PROMPTING_STANDARD`). Read it before writing a `skills/` record or a line that loads into sessions. Applied to a record:

- **Answer, condition, reason.** `## Conclusion` leads with what is true and what to do about it, names the condition that changes that action (when it holds, when it does not), and keeps the reason next to each constraint. A version or setting the answer depends on is a validity condition, not a date.
- **The action, not a catalogue.** Say what to do. Keep a prohibition only where the boundary would otherwise be lost, with its reason and the safe alternative.
- **Refine, don't append.** A new incident sharpens the sentence of the rule it belongs to; it does not get its own paragraph or heading. What no longer holds is deleted, not annotated.
- **Signal, not transcription.** What the current code shows in a minute is pointed to by path, not restated. Keep the why, the trap and the non-obvious; a record that has grown into a code walkthrough is cut back to those.
- **Evidence stays evidence.** User quotes, `## Symptom` and quoted errors are what happened, not instructions; keep them distinct from the guidance written around them.
- **The description routes.** `description:` names the question the file answers (for `skills/`, what it does and when to use it) and changes whenever the conclusion does.

## Language

Write memory in English, whatever language the session used: every role searches in English, and English costs fewer tokens on every read. The user's own words stay verbatim in their original language: the `## Symptom` text, and any quoted request, correction or constraint (in quotation marks or a `>` block). Never translate, trim or reword a quote; write the English around it. Words Rubato uses in Korean with a fixed meaning: 사고 = thinking when it is a model's reasoning (사고 블록, 사고 설정, 사고량) and an incident or failure otherwise (입금 미반영 사고, 막아야 할 사고 목록 = the list of failure scenarios to prevent), 꿈 = dream (the memory maintenance run), 기억 = memory, 의도/인텐트 = intent, 서브에이전트 = subagent, 팀원 = teammate, 센파이 = Senpi, 파이 = pi, 루바토 = Rubato.

## Current answer only

The file does not speak about time: no "this used to be B", no dated sections, no "outdated" markers, no contradiction comments. Git owns history (`git log -p <file>`). Why B was wrong belongs in `Rejected:`.

Writing is read-modify-write:

```
1. memory_search "<the question>"   is a file already answering it?
2. found      -> edit it: overwrite Conclusion, add the rejected candidate to Rationale
3. not found  -> create it
4. meaningless now -> delete it
```

When you find a wrong claim, delete or rewrite it on the spot. When two files answer one question, merge them and delete one. When what you learned invalidates another file, fix that file too. Deleting is safe; git keeps everything.

## When to write

When a thread of work closes, not every turn: per-turn writes splinter one episode into fragments. The daily dream reads the day's sessions and catches what the session did not write.

## Commands

- `memory_search` in Rubato, `msearch "<query>"` from a shell elsewhere: search this project's memory together with the shared memory about the user; scope `user` (`-u`) searches only the user's, `all` (`-a`) every store. Query in English, the language the records are written in, with short anchors (a component, an error, a decision). A raw error or the user's own words also match, because `## Symptom` keeps them verbatim.
- `memory` and `memory_apply_patch`: how a session writes memory (`scope: "project"` by default; pass `scope: "user"` only when the user explicitly asks to save or update shared user memory). Each change is committed with the `reason` you give, which is what `git log` shows later. Load them with `tool_search` when they are not active. A file written with a shell or a file tool is committed by the next writer under a generic message, so its reason is lost.
- `rubato dream [<store>]`: show status, or run the named store now. The dream reads the sessions, not the code: it files closed judgements into the closest record, passes user observations with their task context to the shared curator, and moves records unused for 60 days to `archive/` unless they change a future decision (`rubato dream --restore` brings one back). `rubato dream --cleanup <store>` rewrites records that break this standard for review before `--land`. `rubato dream --user` reviews the shared records from their evidence. See `harness/README.md` for scheduling, the landing gate and the one-time English migration.
