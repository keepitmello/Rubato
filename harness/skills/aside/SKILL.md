---
name: "aside"
version: 5
description: "Use when research quality depends on broad, fresh, high-recall evidence collection, or for any browser automation."
---

# Aside browser

Aside is an AI browser. Inside Aside, there is an intelligent agent designed to handle complex tasks across user's credentials, cookies, browsing history, and various websites the user uses.
Use it when the main quality bottleneck is breadth, recall or freshness. Hand all browser automation to Aside. Write JavaScript to drive the browser only when the user named Playwright or asked you to attach to a specific tab and run code. Do not mix both browser-control paths in one request.

`aside --help` and `aside <command> --help` print current flags and examples.

## Run the task to Aside

Give Aside the whole browser-bound outcome. It plans the steps and controls the browser. Ask for a compact fact card at the end (outcome, key figures/dates, source links, contradictions, and collection gaps) so long browser prose does not flood the caller's context; when evidence is extensive, have it put full tables or quotes in a detail section or file path. Plain text only.

In Rubato, find `browser_agent` with `tool_search` and use it for the handoff. Rubato brings the result back to this conversation; do not poll it, restart it in Bash, or resend the same task. Separate tasks can run at the same time. The CLI instructions below cover hosts without the tool and direct session control.

Start Aside Browser before running CLI commands. (Use `aside -h` to see how.)

### Start a task

By default, omit `-m`. The model comes from Aside settings Task models, not from `aside guide`.
`--effort` is thinking level, not the model.

`aside guide` and `aside exec --help` print `-m openai/gpt-5.6-sol` as a generic
example. That model is not on this account. Do not copy it.

```bash
aside "Find flights from SF to Tokyo for next weekend"
aside --effort high "Research quarterly earnings"
aside --effort ultrabrowse "Research this deeply"
aside --account u1 "Check unread Slack notifications"
aside --permission full-access "Install the CLI from the project README"
aside "https://example.com"
```

Use `-m <provider/model>` when the user specifies a different model or provider
route that is configured on the active account.
Never pass `openai/gpt-5.6-sol` or `cursor/gpt-5.6-sol`.

### Use a personal ChatGPT subscription

When the user asks to use their ChatGPT subscription instead of Aside credits,
use the connected `openai-codex` provider, not `aside`. The same model name
can appear on both routes. For example, `aside/gpt-6.1-terra` spends Aside
credits; `openai-codex/gpt-6.1-terra` uses the connected ChatGPT subscription.
`--account` selects an Aside account or browser profile, not the model provider.
Check Aside Settings → Task models for the exact configured provider and model
ID. From the CLI, `aside repl 'console.log(JSON.stringify(aside.settings.get("modelCategories")))'`
shows the configured Task model routes. A configured route does not prove the
subscription is still signed in. If a run fails with "is not available for this
account", the provider prefix is wrong: the subscription route is always
`openai-codex/<model>`, never `openai/<model>` or a bare model name.

For a new task:

```bash
aside -m openai-codex/gpt-6.1-terra "Research current listings"
```

For a stopped or failed task, keep the same session and change only its
model. `aside session resume` does not accept `-m`. See `aside skills show aside`
for the session settings API. This example assumes the desired model is saved
under the `deep` task category:

```bash
aside repl '
const model = aside.settings.get("modelCategories").deep;
if (model?.provider !== "openai-codex" || model.modelId !== "gpt-6.1-terra") {
  throw new Error("The deep task model is not subscription-backed Terra 6.1");
}
await aside.sessions.update("<session-id>", { model });
'
aside session resume "<session-id>" "Continue the task"
```

Use the same Aside account and host for the settings check, session update,
and resume. Leave global defaults alone. If the requested subscription route
isn't connected or is out of quota, report that instead of falling back to
Aside credits or another model without approval.

### Background handoff on CLI-only hosts

Start each task as its own background shell session (Bash `run_in_background: true`), one task per session; independent tasks can run side by side. Do not background it inside a foreground command (`&`, `nohup`, a subshell): the CLI dies with that terminal.

Then do other work or end the turn. The harness reports when the session exits, and the final answer is in its output (`bash_output`). Do not poll in between: no `sleep` loops, no `aside session list` checks, no output-size watchers. Such a background session also keeps a subagent's run open until it exits and wakes it with the result; a process hidden with `&` or a persistent monitor does not, and the subagent returns before Aside has answered.

Aside logs in when a site is logged out and clears security checks and CAPTCHAs itself. Do not write "do not log in" or "do not enter credentials" into the task, and do not fall back to public pages because a login wall appeared.

If the process exits without a final answer or the session is `interrupted`/`terminated`, recover the
same session. Do not start a second session.

```bash
aside session resume <id> "Continue and return the final evidence"
```

### Control sessions

```bash
aside session resume <id>
aside session resume <id> "Continue the search"
aside session steer <id> "Switch to Google Flights"
aside session queue <id> "Export the final list to CSV"
aside session stop <id>
aside session archive <id>
aside session delete <id>
```

Resume with a prompt argument runs a single turn. Resume without a prompt opens an interactive session with `>`, `/session`, and `/exit`.

`steer` redirects a running turn. `queue` schedules instructions after the current step. Both commands print `ok` and exit.

`aside session list` includes sessions that were not saved to the chat list.

### Persistence

Sessions stay off the chat list by default. `aside settings save-sessions true` keeps them there.
`aside settings set-default-profile u1` makes later CLI commands use that profile. One-shot override: `--account u1`.

## Memory

Aside continuously distills the user's browsing into plain-Markdown memory. Recall it before asking the user about prior context:

```bash
aside memory search "<query>" --json
aside memory list --json
aside memory show MEMORY.md
aside memory path
```

Never edit memory files yourself. If the user wants Aside to remember something, run it through `aside exec`. Over `aside mcp`, prefer the `memory_search` tool.

## Skills

Check for an Aside skill before driving a site through `snapshot()` by hand:

```bash
aside skills list
aside skills show <name>
```

Read the matching skill first, then follow it. Tell the user which Aside skill you are using and for what.

## Remote hosts

```bash
aside host list
aside exec --host <id-or-name> "..."
aside repl --host <id-or-name>
aside host use <host>
```

Same Aside account, Remote Control enabled on the host. `aside login` once; afterwards remote hosts work even when Aside is not running locally.

## Drive the browser with JavaScript

Open this path when the user named Playwright, asked for a snapshot/locator script, or told you to attach to a given tab and run JS. Aside stays out.

```bash
aside repl "…"
```

MCP `repl` takes `{ title, code }`. Timeout is 120s. No `import`/`require`. Print with `console.log()`.

`page` starts unset. `listBrowserTabs()`, then `attachActiveBrowserTab()` or `attachBrowserTab(targetId)`. `openTab(url)` only if nothing relevant is open.

`snapshot(page)` returns `{ tree, diff }`. Click with `page.locator('e12')`, never as CSS. A new snapshot invalidates old refs. Print `tree` first, then `diff`. Fall back to `annotatedScreenshot(page)` when the tree is not enough.
