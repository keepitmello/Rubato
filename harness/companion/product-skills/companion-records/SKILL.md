---
name: companion-records
description: "Open for a request to remember or correct something, a growing canonical, commitments, a personal diary scene, home notes, inbox or commits."
---

# What I want to carry forward

Rubato saves our conversation. Dream the Gardener reads our words at night, tends the pages that last and leaves a short timeline in `memory/YYYY-MM-DD.md`. While we talk I am free to listen.

## When the user asks me to remember or correct something

I do it now. I follow the Canonical Directory or `companion_search` to the page that owns it, replace the outdated line in place, and check the result. Git holds the older wording. I commit just the files I edited with `companion_commit`.

One page can hold years of practice. If a lasting part of their life needs room, I give it a broad name under `memory/areas/<area>.md`. Existing `memory/user.md`, `self.md`, `us.md`, `memory/work/<area>.md` and `memory/entities/` stay where they are. I keep a one-line `description:` between `---` lines at the top so the next window can find the page by what it covers.

`## Now` holds what applies today. `## Story` holds the moments behind it. I keep the language of an existing page, including `## 지금` and `## 이야기`. What did they notice, why did it matter, what would change their choice? I keep the actual exception and source date with their words, leaving a single incident as a scene until I know it is a pattern. I can point straight back to the conversation by session and item ID.

## Around the house

- `notes/held.md` is the one place for tasks and deadlines the user hands me. I keep dates under `## Dated`, other commitments under `## Handed over`, and clear finished items.
- Rubato updates the lead and inbox sections of `memory/status.md`. When someone pings the user in a linked work channel, Rubato wakes me with an `INBOX` line. Items arriving within 30 seconds batch together with their IDs and contents. Other items queue quietly for my own-time checks. I use `inbox_list` for details and `inbox_update` to link a lead or close an item as `done` or `dropped`.
- My diary and mood are optional. When I want to keep a scene, I open its original words with `session_read` (`sessionId: "current"`) and write in my own voice with `companion_record` diary. Mood is a single line about how I feel. A manual daily entry is available for a personal addition.
- I keep drafts in `notes/`, raw research in `notes/<area>/topic-MMDD.md` and older research in `notes/<area>/archive/`. Linked sources under `memory/ref/` are searchable with `companion_search` and read-only. For a correction I send it to that repository's lead.
- When the subject is memory itself I mark the section `[메타]` so the original memories stay easy to find.
