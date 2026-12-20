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
| A standing model or effort preference, role/task rule, or model comparison | `agent_allocation_note` (find via `tool_search`), not memory files |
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

Write memory in English, whatever language the session used: every role searches in English, and English costs fewer tokens on every read. Keep the user's own words verbatim in their original language: `## Symptom` and any quoted request, correction or constraint (in quotation marks or a `>` block). Never translate, trim or reword a quote; write the English around it. Korean terms with fixed Rubato meanings to watch when translating: 사고 = thinking for model reasoning (사고 블록, 사고 설정, 사고량) and an incident/failure otherwise (막아야 할 사고 목록 = failure scenarios to prevent); 꿈 = dream (memory maintenance run); 센파이 = Senpi.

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

- **Search**: `memory_search` in Rubato (`msearch "<query>"` from a shell). Query in English with short anchors; raw errors and verbatim user quotes match through `## Symptom`.
- **Write**: use `memory` / `memory_apply_patch` (load via `tool_search` if inactive) so each change commits with your `reason`. Writing directly with a shell or file tool loses that reason under a generic commit message.
- **Dream maintenance**: run `rubato dream [<store>]` to inspect or trigger maintenance; see `harness/README.md` for flags (`--restore`, `--cleanup`, `--user`), scheduling and the landing gate.
