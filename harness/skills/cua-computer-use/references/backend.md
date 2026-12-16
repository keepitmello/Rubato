# Cua Driver

Use `cua-driver list-tools` and `cua-driver describe <tool>` for the installed platform. Rubato owns the desktop lease and session cleanup. Use the assigned public session label on every call. The driver owns observations, actions, batching and verification.

## Daemon and permissions

```bash
cua-driver call health_report '{}'       # always provide the JSON argument
cua-driver status                       # not running: open -g -a /Applications/CuaDriver.app
cua-driver permissions status --json    # the daemon's own grants (com.trycua.driver)
cua-driver permissions grant            # walks through the macOS prompts; needs a person
```

`call` needs the daemon; it does not start one. Rubato starts it when the app launches. Start it through LaunchServices (`open -g -a`) so the daemon is its own responsible process and its grants are CuaDriver.app's, not those of whatever spawned the command.

## Observing

- `get_window_state` needs `pid` and `window_id` (from `list_windows` or `launch_app`). Pass `"include_screenshot": false` and `"query": "<label>"` (or `"since": "latest"` after a step) for compact markdown trees (`- [N] ...`, addressed as `"element_token": "<snapshot_id>:N"`). When you need to inspect pixels, pass `"screenshot_out_file": "/tmp/....png"` (or CLI `--screenshot-out-file`) and view it with `read`.
- Electron and Chromium apps: the driver turns on their web accessibility tree itself. A fresh Linear window read as 154 elements, login buttons included.
- Modal sheets and file pickers (`NSOpenPanel`, Go-to-Folder, confirmation sheets) appear as separate windows in `list_windows({pid, on_screen_only: false})`. Target the sheet's own `window_id` rather than sending keys to the parent window.
- Some apps expose a window only to WindowServer, with no accessibility window (Calculator while it sits in the Stage Manager strip). Bring the app forward and read again before falling back to coordinates.

## Acting

- Prefer `run_steps` with `"observe": {}` whenever you know one or more actions and want the updated state back in one round-trip.
- `type_text` inserts through accessibility first, so it is immune to the input source (Korean IME) and reaches background windows. Prefer `type_text` over `set_value` in search/Go-to-Folder fields so completion and validation fire, and verify the field value when needed.
- `press_key` (`key`, optional `modifiers`) and `hotkey` (`keys`) default to background delivery. Menu key equivalents (cmd+c, cmd+shift+g) and confirmation Return in modal sheets typically need `"delivery_mode": "foreground"`, which fronts the window briefly and restores the previous app.
- `clipboard_write` can place plain text, an image (`image_path`), or a file URL (`file_path`) directly on the clipboard without shell helpers.
- `invoke_menu` takes the exact menu path in the app's language, e.g. `["파일", "신규"]` for TextEdit File > New on a Korean system.

## Stage Manager

With Stage Manager on, every window except the current stage is a thumbnail in the side strip (a 700×500 TextEdit window became 87×100). Tree reads, element clicks, typing and menus still work there. Screenshots capture the thumbnail, and anything that depends on window geometry fails. Bring the target app to the front (`bring_to_front`, or `open -a <App>`) before capturing or pointer work, then return to the user's app.
