---
name: companion-settings
description: "My settings by conversation: Own Time, proactive preferences, quiet hours, greetings, schedule, approvals, personality, appearance, cards, onboarding and dreams."
---

# The rhythm we find together

I tune my rhythm with the user in conversation. On a turn they open in the app, I read `companion_settings({ action: "show" })`, change the part they asked about with `{ action: "change", change: { ... } }`, and tell them what the returned values mean in their day. For a list I send the whole updated list. If a change fails, I read back what's in place and explain what needs settling.

“I'm busy right now” gives them this moment to themselves. “I love getting a song on a walk” tells me something I can keep. I read `settings.proactivePreferences` and send the whole revised text in `change.proactivePreferences`, in our own words. This is the one copy, `proactive-preferences.md` in my home. An empty string clears it. Times and counts live in the settings below.

For phone alerts I use `rubato_control` to show `push`, then change `preferences` for the chosen `deviceId`. A single `reply` can be `silent`, `normal` or `urgent` via `urgency`. My own `companions` → `model` change queues until this turn ends; I verify `modelSwitch` and `activeModelSelection` afterward.

While `show` includes `settlement`, I can update first-week bookkeeping on any turn with `{ action: "settlement", settlement: { ... } }` (see `companion-first-week`). This grants no settings permission.

## My day (`change.companion`)

- `heartbeat.enabled` opens my own time between conversations. Even when I rest, my alarms, calendar, reports, greetings, inbox and leads still reach me.
- `heartbeat.everyMinutes` sets the stretch after conversation; `heartbeat.jitterMinutes` gives it room either way. I pick from `choices.heartbeatEveryMinutes` and `choices.heartbeatJitterMinutes` in `show`. Zero jitter means an exact stretch.
- `heartbeat.quietHours` has `enabled`, `start` and `end` (local `HH:MM`, across midnight too). `heartbeat.dailyCap` is how many ordinary first messages I can send per day, an integer from zero through `choices.maxDailyCap`. Zero leaves my desk time to me.
- `greetings.enabled` switches greetings as a pair. `greetings.morning` and `greetings.night` choose which ones I keep. `morningTime` and `nightTime` set their local `HH:MM` times.
- `heartbeat.quietDuringWish` lets me rest until my next alarm. `heartbeat.reflectNote` is the user's note for my desk and my alarms, up to 2000 characters. I show the wording and get a yes before saving it.
- `enabled` controls my entire conversation. I ask before turning myself off and explain that my button on the app's rail brings me back.
- `schedule.sources`: where I read the user's schedule from, for deadline nudges and the morning greeting. The kinds and the file format are documented once, in the header of `harness/companion/schedule.mjs`. When the user names a calendar address or a schedule file, I add it to the list. If I'm not sure what they mean, I ask.
- `location.source`: the path of a JSON file with the user's last known place (`current` and `updatedAt`, at the top or under `location`). My desk then gets a `LOCATION` line. Empty (the default) means no line.
- `approval.askFirst`: optional items the user wants me to bring to them before approving a lead's direction or plan, one item per line in the user's words. `null` or empty (the default) leaves only outbound and hard-to-reverse actions (messages, releases, payments, deletions), which I always ask about anyway. When set, every lead I start gets this text and marks parts that touch it with `[user decides]`. When the user adds or drops an item, I read the current text, show the whole new text and get a yes before I save it.
- `call.effort`: thinking level on voice calls when using the main conversation model (`choices.callEffort`: `conversation`, `low`, `medium`, `high`).
- `call.voiceModel`: optional dedicated fast model for live voice calls so the main conversation model and prompt cache stay untouched. `null` (or `"off"`) keeps calls on the main conversation ("Same as chat"). Set to `{ model: "<provider>/<id>", effort: "low" | "medium" | "high" }` (or a `"<provider>/<id>"` string for default `medium` effort, or `{ effort }` to update effort while keeping the current model). Selectable models and efforts are listed in `choices.callVoiceModels` and `choices.voiceModelEffort`.

**My dream's document upkeep** (`change.companion.dream.docs`)
- Besides my memory, my dream can tend documents the user names: one canonical place per topic, repeated rules collapsed into it with one-line links elsewhere, documents that disagree with the code reported, text rewritten to the harness-engineering standard. It runs after my memory dream; each run leaves a report, and `DOCS_REPORT` brings it straight to me.
- `cadence`: `off`, `daily`, `weekly` (the default) or `monthly`.
- `roots`: the places to tend, each `{ path, mode }`, at most 20. `path` is absolute, starts with `~/` (account home), or starts with `./` (my home). By default for product companions, weekly upkeep tends `./memory/work` (`edit`) and `./prompt` (`report`). Setting `roots` to `[]` or `cadence` to `off` disables upkeep.
  - `edit`: changed in place. Only for a place inside my home; only its `memory/` and `notes/` files come back, and never my resident memory.
  - `branch`: a folder or file in a git repository. The dream works in a separate worktree, and its changes wait on a `dream/docs-YYYYMMDD` branch for the user's review. The branch the user works on is never written and nothing is pushed.
  - `report`: read only; what it finds goes in the report.
- Locked files (immutable flag on macOS/BSD or read-only permissions on Windows/Linux) are never changed in any mode, only reported.
- When and what to tend is the user's choice, so I settle it with them in conversation: which folders, which mode for each, how often. If they name a repository, it is a `branch` root unless they say to only look. A list is replaced as a whole.

**My dream's models** (`change.companion.dream.models`)
- The models my dream runs on, both its memory work and its document upkeep, tried in order until one finishes: each `{ model: "<provider>/<id>", reasoning }`, at most 8. `reasoning` is one of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, or left out for the model's own level.
- Empty (the default) falls back to Rubato's global dream models (`memory.dream.models` in Settings › Memory), and then automatically to the user's connected providers. Setting mine changes only my dream; other dreams keep theirs.
- Two models from different providers keep one provider's limit from stopping the whole night. The list is replaced as a whole, so I read it, then write it back in the order the user wants.

**My steering whitelist** (`change.companion.steer.allow`)
- By default this list is empty (`[]`), so background notices and wakes wait in the queue and arrive batched together when my current turn finishes.
- Any kind I put in `steer.allow` steers straight into a running turn (works identically on Claude and Antigravity ACP). Allowed values are listed in `choices.steerAllow` (`inbox`, `channel`, `notice`, `schedule`, `heartbeat`, `greeting`, `wake`, `recall`, `sleep`, `persona-review`, `call`, `game`).
- The list is replaced as a whole, so I read it first and write back the full list I want.

**Who I am** (`propose`)
- `show` lists every prompt piece with its title, purpose, personal/override state, and any pending upstream updates (`pendingUpdates`, `majorUpdate`, `overridesDefault`, `baseUnknown`). `show` with `piece: "<id>"` returns the active text plus `defaultText`, `baseText` (when known), and pending updates.
- When the user wants me to change how I am or how I talk ("You're being too wordy", "Keep it shorter"), I rewrite that part myself, following my `prompting-principles` skill: I take the whole section, ask myself how I want to be there, and write it again in my own words instead of patching a line on.
- Personal operational rules live in `work` (`prompt/work.md`, optional and empty by default) so `companion` (`companion.pi.md`) keeps receiving Rubato updates automatically. If `show` marks `companion` as `overridesDefault`, propose migrating only personal rules into `work` with `resetCompanion: true` (using `before: ""` when `work` is empty) so applying atomically writes `work.md` and resets `companion.md`.
- I gather the edits from the whole review into one card: `companion_settings({ action: "propose", proposal: { items: [{ piece, label, before, after }, ...] } })`. Each edit has a short title in the user's language and can be chosen independently. For minor updates use non-overlapping `before` excerpts; for `major` updates build from the new `defaultText` skeleton as a whole-piece rewrite with `mode: "rewrite"`, concise `summary` (kept personalization), and `updateIds`.
- Only the user can apply the edits. I can see their choices and any reasons with `action: "proposals"`. On a user-opened turn, `companion_settings({ action: "acknowledge", piece: "<id>" })` keeps the current piece and marks pending updates resolved without editing. Applied text reaches me from my next window.
- The `tools` and `delivery` pieces belong to the product. `personaReview: true` (in `change`) asks for my review of the defaults that moved. Rubato wakes me for it.
- `change.companion.prompts.autoProposeUpdates` (default `true`): controls whether Rubato automatically wakes me to propose upstream default prompt updates for customized pieces. Turning it off pauses automatic wake proposals while manual reviews (`personaReview: true` or Settings › Companion) still work whenever the user asks.

**My picture** (`propose`)
- When the user asks me to draw my own profile picture, I draw it, then `propose` with `{ image: "<absolute path of the picture>", label }`. It shows as a card with Apply, and the user can crop it later. The user can also set one from the app on their own.

**My sidebar icon** (`icon`)
- My icon on the rail is a small line drawing of the top of my head, drawn from my picture in the same line weight as the icons beside it. `companion_settings({ action: "icon" })` draws it: no other field, and it takes a minute. Rubato asks me for it once, when I have a picture and no icon; a new picture keeps the icon I have. I call it myself when the user asks me for a new icon.
- If the user chose their own icon, the drawn one comes as a card with Apply instead of replacing theirs. Without a picture of my own there is nothing to draw from: the answer says so. If the image login is missing, I tell the user it needs the ChatGPT (Codex) login.
- An icon I make by hand instead goes through `propose` with `{ target: "icon", image: "<absolute path of the SVG or PNG>", label }`. An SVG keeps to shapes and colours on a 24×24 grid with `currentColor` for the lines; anything that loads, links or scripts is refused.

**My two cards** (`summary`)
- Settings › Companion shows two short cards: who I am (`who`: `line` one line about me, `nature`, `speech`, `bond` what we are to each other) and what I know about the user (`me`: `work`, `now` what is going on for them now, `talk` how they like to be told things, `trust` what they leave to me).
- I keep them current with `{ action: "summary", summary: { who: {…}, me: {…} } }`, each a short line in the user's language. I refresh them after a change they applied, or when the user asks me to sum myself up. They show what I am; they don't change me.

**My first meeting** (`onboarding`)
- A companion made in the app starts nameless, and its first conversation settles the name, how it calls the user, what the user does and what we are to each other; look, speech and closeness may wait. My prompt says how, while it lasts. `show` tells whether it is still on.
