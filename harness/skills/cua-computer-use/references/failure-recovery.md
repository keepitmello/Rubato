# Failure recovery

## Permissions

`cua-driver permissions status --json` answers for the daemon's own identity (`com.trycua.driver`); with no daemon running it reports `unknown`. If Accessibility or Screen Recording is off, ask the user to press Set up under Settings → macOS Permissions → Computer use, or to run `cua-driver permissions grant`. The prompts need a person.

A row in System Settings can read "on" and still be denied: the grant is bound to the app's code signature. The Cua installer keeps grants across compatible releases and resets them when it cannot. Remove the CuaDriver row, then grant again.

## Interrupted work

If a task stops during a possible write, do not replay or continue it. Check the application with a fresh read-only task and report what actually landed. Rubato ends only its own orphaned driver session under the desktop lease.

For duplicate app registrations, review Settings → Permissions → Computer use → Repair. Confirm only after checking the live diagnosis. Repair does not reset permissions or delete copies.

## Errors

- `daemon is not running`: `open -g -a /Applications/CuaDriver.app`, then retry. If it still says so while `pgrep -f "CuaDriver.app/Contents/MacOS/cua-driver serve"` lists a process, check the executable identity and confirm the socket is stale. Once no task owns the desktop, stop only that stale daemon PID, reopen through LaunchServices, and verify `cua-driver status`.
- `stale_element_token`: the token came from another session or an older read. Put the same `"session"` label on every call and read again with `get_window_state`.
- `ax_window_unresolved`: the window exists for WindowServer but has no accessibility window. Bring the app forward and read again; with Stage Manager on, strip windows often have none. If it stays empty, stop instead of guessing coordinates.
- `window_id_not_found` / `window_owner_pid_mismatch`: list windows again; the window closed or belongs to another process.
- An app that runs but has no window at all, and `open -a` brings none up (seen with System Settings), is stuck. Quitting and reopening it is the fix. Do that yourself only for an app with no unsaved work, such as System Settings; otherwise ask the user.
- `unknown option '--json'`: `cua-driver call` always returns JSON and has no `--json` flag (only `cua-driver permissions status --json` takes `--json`). Pass JSON as a positional argument or on stdin.
- Unrelated system/permission dialog on screen (e.g. another app's `SecurityAgent` prompt): never type into or dismiss it, but continue acting on the target app if its controls remain reachable; stop only when the target interaction itself is blocked.
- `"status":"refused"`: nothing was dispatched. Read again and retry once.
- Any other failure during or after dispatch: treat delivery as unknown. Observe before deciding anything.
- Expected state is already present: do not repeat the mutation.
- Resulting state cannot be determined: stop and report the ambiguity.
