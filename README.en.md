# Rubato

**A multi-model harness where your own agent org works**

> **Stop playing middle manager to your coding agents. Stay focused on what you're building.**

[한국어](README.md) · [Download Releases](https://github.com/keepitmello/Rubato/releases) · [Design Philosophy (Korean)](docs/philosophy/README.md)

Running several coding agents at once gets exhausting fast. You bounce between tabs, remember what each thread knows, rewrite context by hand, and wade through walls of stiff, jargon-heavy status reports. The smarter the models get, the faster your own attention becomes the bottleneck.

Built from [T3 Code](https://github.com/pingdotgg/t3code), **Rubato** unifies Claude, OpenAI Codex, and Gemini (Antigravity) on **a single battle-tested Pi harness** and redesigns the UI around it. Talk casually with **Segno** — an always-on Chief of Staff — while project leads and multi-model **taskforces** handle building and real verification behind the scenes. Browser automation, macOS computer use, and product skills come built in, ready to run on the subscriptions you already pay for.

The name comes from *tempo rubato* ("stolen time" in music): move briskly on straightforward tasks, and take the time and team structure a hard problem actually deserves.

## How It Differs from T3 Code

[T3 Code](https://github.com/pingdotgg/t3code) relays Claude Code, Codex CLI, and Antigravity as separate drivers. Rubato runs all of them on one unified Pi harness, so switching models never breaks your workspace.

| | T3 Code (Upstream) | **Rubato** |
|---|---|---|
| **Runtime** | Relays Claude Code, Codex, and Antigravity CLIs separately | **Swaps models on a single Pi harness** |
| **Context & Memory** | Split across `CLAUDE.md`, `AGENTS.md`, and `.gemini` | **Shared working notes, `dream` memory, and `intent` across every model** |
| **Model Switching** | Different CLIs require starting a new thread and copying context | **Switch Opus ↔ Codex ↔ Gemini mid-thread** |
| **Workflow & UI** | Stock multi-CLI chat UI with per-CLI tool differences | **Redesigned UI · consistent tools & skills · Segno & taskforces** |

## Get Started in Minutes

Everything ships inside one desktop installer — engine, tools, and skills included. No Git, Node.js, pnpm, or terminal build required.

1. **Download the app** — Grab the installer for **macOS** (`.dmg`) or **Windows** (`.exe`) from [GitHub Releases](https://github.com/keepitmello/Rubato/releases).
2. **Connect your subscriptions** — Sign in under **Settings → Providers** with the accounts or API keys you already pay for (Claude, OpenAI Codex, Cursor, xAI, Kiro, Antigravity) and start talking right away.
3. **Pair your phone (optional)** — Turn on [Tailscale](https://tailscale.com/download) on your computer and phone, then scan the QR code in **Settings → Connections** from the **iOS** (TestFlight) or **Android** app to pick up your desktop sessions from anywhere.

Close the window anytime — Rubato stays quietly in your macOS menu bar or Windows system tray so ongoing runs, schedules, and mobile access stay alive. Updates download in the background while you work and wait for active tasks to finish cleanly before restarting.

## Replies Built to Scan, Not Decipher

Most coding agents talk too much and too stiffly. Ask a simple question and you come back to a dense wall of function names, internal jargon, and robotic prose that feels like homework to read.

- **Short, plain, human language** — Rubato's Lead speaks with the crispness of aviation maintenance phrasing and the ease of a teammate next to you. It leads with the answer in the first sentence, skips filler, and explains *what changed in behavior* in everyday words rather than dumping raw variable names at you.
- **Visuals first whenever pictures beat prose** — Instead of making you parse five paragraphs of architecture or trade-offs, Rubato proactively draws clean tables, flow diagrams, UI mockups, and interactive previews right inside the chat so you can grasp the situation at a glance.

## One Partner in Front, a Real Team Behind — Segno & Taskforces

Even when half a dozen workstreams are moving at once, you never have to play human router between agents.

```
You ◀──chat & voice calls──▶ Segno (Chief of Staff · holds context & priorities across projects)
                               │
                               ├──▶ Project Lead (shapes goals & surfaces real choices)
                               │        │
                               │        ├──▶ Owner      drives one outcome end-to-end (investigate → build → check)
                               │        ├──▶ Owner      moves an independent workstream in parallel
                               │        └──▶ Verifier   starts alongside Owner · runs & stress-tests the real build
                               │                 (Owners and Verifiers resolve issues directly peer-to-peer)
                               └──▶ Another Project Lead …
```

### Segno, Your Always-On Chief of Staff

Juggling multiple repositories usually means babysitting multiple chat windows. With [Segno](docs/philosophy/segno.md), you talk or hop on a voice call with a single partner who knows all your active projects, delegates work to project leads, and brings back only the outcomes and decisions that need you.

- **Proactive on its own rhythm** — Rather than sitting idle until prompted, Segno wakes on a gentle heartbeat and morning/evening check-ins to check stalled work, review upcoming schedules, and bring you prepared options.
- **Brainstorm freely without derailing active work** — Tossing around a side idea mid-flight (*"what if we switched coupons to points?"*) won't silently hijack a team that's fixing a checkout bug right now. Running work stays locked to what you agreed until you explicitly say to change course.

### Taskforces That Finish It Right the First Time

Small tasks finish right away in a single session. When splitting work actually pays off, the Lead spins up a multi-model [taskforce](docs/philosophy/taskforce.md) mixing the strongest models across your connected providers.

- **Concurrent verification that actually runs the build** — Post-hoc code reviews are easily charmed by the author's own summary. In Rubato, a Verifier from a different model family starts *at the same time* as the Owner, sets pass criteria from your original goal before seeing the implementation, and **runs the software directly** to try to break it. Owners and Verifiers iron out bugs peer-to-peer so your main chat stays clean.
- **No brittle cover-up patches** — When work is handed off, Rubato separates hard user requirements from provisional code hunches. If an Owner opens the codebase and finds reality contradicts the hunch or blows up the scope, stopping to report that cleanly is treated as a first-class result — removing the pressure to ship sloppy workarounds.

## Batteries Included — Built-In Features

With most harnesses, installing the tool is just the beginning of a weekend spent wiring up MCP servers, browser drivers, and OS permissions. Rubato comes complete out of the box so your agents can work beyond the terminal on day one.

- **Browser Agent** — Goes beyond search snippets to navigate pages, work inside your signed-in web sessions, gather fresh evidence, and automate real browser tasks directly.
- **Computer Use** — Sees and drives native macOS apps that have no CLI or API, clicking through real screens to test the UI it just built for you — with macOS permissions managed from one settings panel.
- **Deep Research & Image Generation** — Run heavy external research jobs or generate and edit UI assets and visual mockups straight inside the conversation without switching tools.
- **Four Native & Desktop Surfaces** — Work on **macOS** and **Windows** at your desk, and stay connected on **iOS** and **Android** on the go with instant QR pairing, completion/approval push alerts, and live voice calls with Segno (paired Android phones even receive new app updates directly from your desktop).

## Taste and Craft Built In — Bundled Skills

You don't need to spend hours crafting system prompts or hunting through skill repos to get thoughtful work. Rubato ships with focused skills honed across dozens of real builds, loading them only when the moment calls for them.

- **Product framing & reframing (`product-framing` · `product-reframing` · `metaframe`)** — Keeps fast models from building the wrong feature at top speed. Before code is written, it helps sharpen who it's for and why it beats current alternatives, researches outside angles when every idea looks the same, and steps back to rethink the problem when local fixes keep breaking each other.
- **Task-driven frontend UX (`frontend-ux-router`)** — Designs screens, flows, and landing pages around what a person is actually trying to do on the page rather than dumping an inventory of backend fields.
- **Prompt craft & visual delivery (`claude-prompting-lab` · `visual-delivery`)** — Brings research-backed model guidance to prompt and agent design, and ensures charts, diagrams, and tables read cleanly across light mode, dark mode, desktop, and mobile.

## Memory That Learns Your Projects Without Getting Messy

Starting every new session from zero — re-explaining your architecture, past trade-offs, and personal preferences — gets old fast. Yet tools that blindly dump every past chat into memory quickly turn into a contradictory junk drawer that makes the agent slower and more confused.

Rubato's [memory](docs/philosophy/memory.md) is built to stay sharp after months of daily work on the same product.

- **`dream` distills what matters overnight** — At the end of the day, Rubato reviews your conversations to keep *why* key decisions were made, what alternatives you ruled out, and how you like to work. When your mind changes, it updates the current answer in place and quietly retires stale context so old decisions never haunt new searches.
- **`intent` carries your agreements forward** — For meaningful changes, Rubato remembers what you asked for and the constraints you set, automatically carrying still-valid promises into follow-up work on the same system so requirements don't slip through the cracks.
- **Fast and clear across marathon sessions** — Even hours into a deep session, Rubato carries live working notes and exact original references across context windows instead of flattening history into lossy summaries, while keeping prompt caches warm so turns stay quick and economical.

## Going Deeper

*Note: Most internal design essays and operational guides are currently written in Korean.*

- [What Rubato Pursues](docs/philosophy/README.md) — Core design priorities
  - [Opening Thought and Carrying It to Outcomes](docs/philosophy/thinking.md)
  - [How a Taskforce Works Together](docs/philosophy/taskforce.md)
  - [Working Memory and Three-Axis Long-Term Memory](docs/philosophy/memory.md)
  - [Segno, Chief of Staff](docs/philosophy/segno.md)
  - [A Lightweight Harness Built to Last](docs/philosophy/lightweight-harness.md)
- [Harness Operations Guide](harness/README.md) — Accounts, permissions, schedules, and memory settings

## Local Source Mode (For Contributors)

Everyday users only need the installers on [Releases](https://github.com/keepitmello/Rubato/releases). If you are modifying Rubato's own engine, prompts, or desktop UI, run against your local checkout (requires Node 24+, Bun 1.4+, and pnpm):

```bash
git clone --branch rubato/base https://github.com/keepitmello/Rubato.git
cd Rubato

# Launch Desktop in isolated developer mode without touching an installed Rubato.app
bash harness/t3-integration/dev-gui.sh --apply --build
```
