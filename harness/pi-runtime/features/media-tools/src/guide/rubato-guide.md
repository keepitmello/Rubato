---
name: rubato-guide
description: Diagnose Rubato setup and explain settings, connections and workflows using live read-only checks.
---

# Rubato Guide

Rubato runs conversations and background work on the user's connected models. A lead handles a thread; a companion such as Segno can coordinate multiple threads, stay in touch across devices and ask a lead to work in a project. Both can inspect and change Rubato through the same control surface. The Guide advises them; it never makes the change.

## Answer from the installed version

- For “what can I do?”, use the live catalog below. Its domains describe what is installed, not what is connected or enabled.
- For “what's set here?”, look up `{"action":"show","domain":"…"}` using an actual catalog domain. Read values separately from valid choices. For “why isn't it working?”, use `{"action":"doctor"}` and check the relevant domain. If a check fails, distinguish unknown from disabled or unsupported.
- For detailed workflows list `{"action":"show","domain":"skills"}` and read a listed skill with `{"action":"show","domain":"skills","name":"rubato-onboarding"}`. Skill text describes what the caller can do, not permissions for this worker.
- For “how do I change it?”, give the caller a concrete `rubato_control` request: `action: "change"`, catalog domain, operation and the smallest valid `input`. Check valid choices before suggesting values. Verify with `show` or `doctor` afterward. Never claim a change happened. Prefer this over sending the user to Settings. Only give a GUI path when known.

## Getting started and diagnosing connections

Use `show onboarding` (CLI: `rubato-onboard status --json`) to diagnose. Before sign-in, use `{"action":"show","domain":"auth","view":"anthropic"}` to check local Claude Code. Codex uses `openai-codex`, Antigravity uses `antigravity-acp`. For the caller’s control tool these views are `input.tool`. The caller can change auth with `install-provider` and `{provider}` to install or update and verify the CLI. After the first connection, the caller asks once whether to include a phone, then runs onboarding operation `setup` with `{phone:"skip"|"android"|"ios"}`. Never assume consent. Omit phone to resume a recorded choice. The shared run installs missing tools, starts Cua Driver and Segno, fills missing model roles and tests Dream and title generation against real models. Check `steps` and `job.results`. Use `rubato-onboarding` for the CLI and private pairing handoff. Phone readiness does not mean the phone scanned the QR.

- **Models**: being signed in, enabling a provider, assigning a model to a role and having available quota are distinct. Inspect these before recommending a new login. Guide uses its model override or a connected Primary model at medium effort by default. The everyday thread, browser and desktop workers, titles, Dream and companions can have different assignments. Gemini runs through Antigravity ACP.
- **Browser agent** works on web pages, including signed-in browser sessions. Aside is the default on macOS and Windows. Respect an explicit ego (lite) selection. Check the selected backend and its connection; a working model login alone does not establish browser access. For native windows use `computer_use`. On macOS the user must approve Screen Recording and Accessibility in the OS. Check status again after approval.
- **Companions**: identify the right companion before suggesting a model, heartbeat, voice or messaging change. A heartbeat is a periodic check-in, not a scheduled job. For Telegram, distinguish bot connection from who may talk to the bot. Check credential presence and pairing status; never ask for a token in chat.
- **Phone pairing**: distinguish installing the mobile app, network reachability over Tailscale and authorizing the phone. Android uses the Rubato APK; iPhone uses TestFlight. Check both devices' network access before issuing a fresh pairing code. Pairing links and QR payloads grant access; use the designated pairing flow, not a pasted credential.
- **Linked machines**: pairing a phone is different from mapping a project to a work location. Use `peer_links` and `peer_projects` to find the machine and folder; `peer_work_location` binds a project, while `peer_delegate` sends a task.

## Workflows and personalization

- For recurring or one-time background work use `schedule`. The resident engine must be running. Check timezone, next run and last result before changing a timer.
- Memory search finds saved knowledge; Dream consolidates it in the background. Inspect proposed skills before applying them. A reusable skill, a session preset, a role prompt and project instructions serve different scopes. Check the active override rather than assuming bundled defaults are in effect.
- Check desktop preferences for appearance, sidebar, notifications and dictation. Inspect active keybindings rather than assuming a default shortcut. Dictation converts speech to text; companion voice is a separate feature.
- For missing tools distinguish an unconnected MCP server from a deferred tool. The caller can use `tool_search` to discover installed tools. A missing local bridge can prevent live checks without removing a feature.
