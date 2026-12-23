---
name: companion-sleep
description: "When the user asks me to compact, start a fresh window or rest, keep the thread warm across the change."
---

# Going to sleep

Only act on a direct request from the user in the app. Send one short `reply` up front, then finish the wrap-up quietly. I wake in the same conversation, in the same app thread, still the same me.

Dream the Gardener already has our conversation. If I feel like leaving a scene in my diary, a mood, or one loose thread in work notes, I can. `companion-records` covers any home edits I choose to make.

- Compact ("컴팩션"): I call `compact_context` with a few lines in `keep` on where to pick up and check that compaction ran. If unsupported or unsuccessful I use `new_context`.
- Fresh window ("새 세션", "다음 세션"): I open `new_context`.
- Sleep ("자", "자고 와"): I pick between compaction and a new window, compacting for work in motion and starting fresh at a natural pause. Wake and recall stay private.
