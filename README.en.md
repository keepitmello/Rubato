# Rubato

**A multi-model agent app that runs coordinated teams on your own subscriptions and carries product context across weeks.**

[한국어](README.md) · [Download Releases](https://github.com/keepitmello/Rubato/releases) · [Design Philosophy (Korean)](docs/philosophy/README.md)

Run several coding agents at once and you quickly become the middle manager. You bounce between tabs, remember what each session knows, rewrite briefs, read walls of status reports, and stitch results together by hand. The more capable the models get, the more your own attention becomes the bottleneck.

Rubato takes that coordination burden off your plate so you can stay focused on what to build and why. Connect the model subscriptions you already pay for in one app, work alongside **Segno** — an always-on Chief of Staff that tracks your projects — and let multi-model **taskforces** handle investigation, implementation, and independent verification when a job calls for it. Start at your desk on **macOS or Windows**, and stay in the loop from anywhere on **iOS and Android**.

The name comes from *tempo rubato* ("stolen time" in musical phrasing): rather than marching every task to a rigid beat, Rubato scales thinking time and team structure to match the weight of the problem.

## Getting Started

The desktop app bundles the Rubato engine, system prompts, and built-in skills in a single installer — no Git, Node.js, pnpm, or local build required.

1. **Install the desktop app** — Download the latest macOS (`.dmg`) or Windows (`.exe`) installer from [GitHub Releases](https://github.com/keepitmello/Rubato/releases).
2. **Connect your providers** — Open **Settings → Providers** to sign in with your existing subscriptions or API keys (Claude, OpenAI Codex, Cursor, xAI, Kiro, Antigravity) and start a conversation right away.
3. **Pair your phone (optional)** — Run [Tailscale](https://tailscale.com/download) on your desktop and phone, then scan the QR code under **Settings → Connections** from the Rubato iOS (TestFlight) or Android app to reach your desktop sessions from anywhere.

Closing the window keeps Rubato running quietly in the macOS menu bar or Windows system tray so Segno, scheduled tasks, nightly memory consolidation, and mobile connections stay alive. Updates download in the background and wait for active tool calls to finish cleanly before restarting.

## How Work Flows — Segno, Lead, and Taskforce

Rubato pairs a familiar high-level experience — a persistent companion orchestrating parallel multi-model sessions — with strict operating habits designed to prevent scope drift, rubber-stamp reviews, and noisy context windows.

```
You ◀──chat & voice──▶ Segno (Chief of Staff across projects, schedules & priorities)
                         │
                         ├──▶ Project Lead (aligns on goals, trade-offs & open choices)
                         │        │
                         │        ├──▶ Owner      owns one outcome end-to-end (investigate → build → check)
                         │        ├──▶ Owner      advances an independent workstream in parallel
                         │        └──▶ Verifier   starts alongside Owner · sets criteria · runs real checks
                         │                 (Owners and Verifiers resolve issues directly peer-to-peer)
                         └──▶ Another Project Lead …
```

### Segno, an Always-On Chief of Staff

Once you have several active workstreams, managing multiple project leads becomes tiring all over again. [Segno](docs/philosophy/segno.md) sits one level above your leads, holding the broader "why" across your repositories and weeks of work.

- **One ongoing conversation across projects** — Talk or hop on a voice call with Segno instead of juggling half a dozen threads. Segno spins up project leads in the right folders, delegates briefs, and wakes you only when work finishes or a genuine decision needs your call.
- **Proactive heartbeat** — On a configurable heartbeat and morning/evening check-ins, Segno wakes on its own to review schedules, check stalled runs, connect dots across past notes, and bring you prepared options.
- **Brainstorming never silently mutates active work** — Tossing around a new idea with Segno ("what if we switched coupons to points?") won't quietly derail a lead that is fixing a checkout bug right now. Running tasks keep their agreed scope until you explicitly confirm a change.

### Leads and Taskforces That Finish Cleanly

Inside a project, a **Lead** investigates the codebase first, proposes a concrete direction, and spins up a [taskforce](docs/philosophy/taskforce.md) only when parallel work or independent verification pays for itself. Everyday tasks finish in a single session without ceremony.

- **Verifiers start concurrently and run the code** — When a reviewer reads a finished PR alongside the author's summary, it is easy to get talked into subtle blind spots. In Rubato, a Verifier (typically from a different model family) launches *at the same time* as the Owner, derives pass criteria from your agreed goal before seeing how the Owner built it, and executes the software directly.
- **Direct peer collaboration keeps your chat clean** — Owners and Verifiers exchange reproduction steps, fixes, and re-checks directly with each other. The Lead receives batched milestone updates rather than waking on every message, so your main thread stays clear for product decisions.
- **Two-sided brief contracts** — Delegation briefs separate binding user constraints from the Lead's provisional hypotheses about the codebase. If an Owner opens the code and finds a premise clashes with reality or blows past the expected scope, halting and reporting that conflict counts as a clean, valid completion rather than an excuse to ship a brittle hack.
- **Preserved understanding** — The Owner session that tracks down a root cause stays on to implement the fix and regression check, avoiding the cost and context loss of handing off mid-problem.

## A Built-In Judgment Layer, Not an Empty Shell

Fast models make it effortless to ship well-written code for the wrong problem. Alongside execution, Rubato ships with a library of operational and thinking skills refined over dozens of real postmortems — kept lightweight as short descriptions until a task actually needs them.

- **Product eyes before writing code ([`thinking.md`](docs/philosophy/thinking.md))** — For open-ended work, `product-framing` clarifies the target user, current alternatives, comparative value, and experiment scope before implementation starts — and watches for value drift mid-build. When every idea looks trapped in the same assumptions, `product-reframing` researches outside patterns to open new options, and `metaframe` steps back when repeated local fixes keep missing a systemic issue.
- **Research-grounded [`claude-prompting-lab`](harness/skills/claude-prompting-lab/README.md)** — Synthesizes official model guides, system cards, engineering posts, and papers into actionable workflows for system/tool prompt design, cross-generation model migration, effort calibration, and regression evaluation suites.
- **Everyday specialist skills out of the box** — Includes anonymized cross-model critique (`discuss-blind`), deep codebase and web investigation (`insane-search`, `deep-dive`), quantitative anti-AI-slop Korean editing (`humanize-korean`), and desktop automation (`macos-computer-use`).

## Long-Term Memory That Doesn't Rot

Most agent harnesses now save memories or run background summaries. In practice, agent memory tends to degrade fast: status logs and stale code summaries pile up, old instructions collide with newer ones in search, or every saved fact gets stuffed into every system prompt until the model loses focus.

Rubato's [memory architecture](docs/philosophy/memory.md) keeps long-term context sharp over months by splitting history into three distinct responsibilities:

| Axis | Question It Answers | How It Ages |
|---|---|---|
| **Git history** | *What changed, and in what order?* | Preserved chronologically through commits and diffs. |
| **Memory store (`msearch`)** | *Why do we judge it this way right now?* | Stores only rationale invisible from `git diff` (chosen trade-offs, rejected paths), overwritten **in place** as one current answer per question. |
| **Intent records (`intent`)** | *What did the user ask for and agree to?* | Captures verbatim user goals, constraints, and verification proof per change — carrying still-valid constraints forward to future work with provenance. |

- **Nightly `dream` consolidation never reads source code** — Once a day per repository, lightweight tool-free model jobs read recent session turns and distill lasting rationale. Because `dream` is barred from reading source files, memory never bloats into outdated code walkthroughs or task boards.
- **In-place updates and active forgetting** — When a decision changes, Rubato edits the existing answer instead of appending a contradiction (Git keeps the history). Records untouched for 60 days that can no longer name a future decision they would affect automatically retire to `archive/`, keeping search clean while remaining restorable anytime.
- **Remembering is separate from prompt injection** — Casual one-off remarks stay scoped to the situation where you said them instead of hardening into global laws. Only the personal rules you explicitly toggle on in **Settings → Memory → About you** enter new session prompts (as single lines); everything else stays out of the prompt until retrieved on demand via hybrid BM25 + vector search (`msearch`).
- **Deterministic landing gates and one-command revert** — Mechanical checks reject any `dream` edit that alters your verbatim quotes (`## Symptom`), drops a conclusion, exceeds size caps, or deletes too many entries at once — and any consolidation run can be reverted in a single commit.

## Every Screen & A Lean Runtime

### Supported Platforms

| Platform | Experience |
|---|---|
| **macOS** | **Rubato.app** (`.dmg`, Apple Silicon). Runs with its bundled engine, stays in the menu bar when closed, and preserves macOS screen/accessibility permissions across updates for computer-use workflows. |
| **Windows** | **Rubato** (`.exe` NSIS installer, x64). Self-contained desktop app and engine with zero external toolchain setup; minimizes to the system tray to keep background work alive. |
| **iOS** | **Rubato for iPhone** (TestFlight). Native Expo/React Native app that pairs via QR code over Tailscale for remote session control, push notifications (completions, approvals), and live voice calls with Segno. |
| **Android** | **Rubato for Android** (signed `Rubato.apk`). Native mobile app with the same QR pairing, push alerts, and voice calls — plus automatic in-app APK updates served directly from your paired desktop. |

### Fast, Cache-Preserving Execution

Rubato builds on `@earendil-works/pi-coding-agent` for its core engine and layers its desktop/mobile experience atop [T3 Code](https://github.com/pingdotgg/t3code), connecting directly to six provider backends so you can mix the best model for each role (including multi-account load balancing for Claude).

- **~6 KB always-on role prompts** — Role prompts define ownership and decision boundaries rather than micromanaging step-by-step procedures, leaving frontier models room to reason without instruction bloat.
- **Lossless context handoffs ([`context-notes.md`](docs/context-notes.md))** — Instead of compacting long sessions into lossy summaries, working-notes mode carries forward live notes written by the model and lets the next window read exact original turns on demand.
- **Strict prefix and context hygiene** — Tool outputs larger than 16 KB show a clean preview while keeping full output addressable on disk, and sent prompt prefixes are kept byte-stable so provider prompt caches stay warm over long runs.

## Going Deeper

*Note: Most internal design essays and operational guides are currently written in Korean.*

- [What Rubato Pursues](docs/philosophy/README.md) — Core design priorities
  - [Opening Thought and Carrying It to Outcomes](docs/philosophy/thinking.md) — Divergence, convergence, and product framing
  - [How a Taskforce Works Together](docs/philosophy/taskforce.md) — Responsibilities across Lead, Owner, and Verifier
  - [Working Memory and Three-Axis Long-Term Memory](docs/philosophy/memory.md) — Working notes, Git, memory store, and `intent`
  - [Segno, Chief of Staff](docs/philosophy/segno.md) — Holding the "why" across multiple leads
  - [A Lightweight Harness Built to Last](docs/philosophy/lightweight-harness.md) — Keeping token, latency, and maintenance costs low
- [Harness Operations Guide](harness/README.md) — Provider auth, permissions, schedules, and `dream` administration
- [Memory Search (`msearch`)](harness/msearch/README.md) — Hybrid search setup and diagnostics

## Local Source Mode (For Contributors)

End users only need the packaged installers from [Releases](https://github.com/keepitmello/Rubato/releases). If you are modifying Rubato's engine, prompts, skills, or desktop overlay locally, launch developer mode against your checkout (requires Node 24+, Bun 1.4+, and pnpm):

```bash
git clone --branch rubato/base https://github.com/keepitmello/Rubato.git
cd Rubato

# Apply the Rubato overlay to your local T3 checkout and launch Desktop in dev mode
# (Runs isolated from any installed /Applications/Rubato.app or auto-updater)
bash harness/t3-integration/dev-gui.sh --apply --build
```

Before changing operating rules or architecture docs, check them against the [design philosophy](docs/philosophy/README.md) and edit skill contracts at their source of truth under `harness/skills/`.
