import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  BLOCKED_GUI_COMMANDS,
  createGuiCommandGuardExtension,
  detectBlockedGuiCommand,
  detectBlockedGuiEvalCode,
} from "./gui-command-guard.mjs";
import { toolPolicyFeature } from "./feature.mjs";

test("blocks blind GUI input synthesis (osascript System Events/keys/clicks, cliclick, xdotool, SendKeys)", () => {
  const blocked = [
    [`osascript -e 'tell application "System Events" to key code 36'`, "osascript"],
    [`osascript -e 'tell application "System Events" to keystroke "v" using command down'`, "osascript"],
    [`osascript <<'EOF'\ntell application "KakaoTalk" to activate\ntell application "System Events"\n  click button 1 of window "Family"\nend tell\nEOF`, "osascript"],
    [`/usr/bin/osascript -e 'tell application "System Events" to perform action "AXRaise" of window 1'`, "osascript"],
    [`env FOO=1 osascript -e 'tell process "App" to set focused of text area 1 to true'`, "osascript"],
    [`bash -c 'osascript -e "tell application \\"System Events\\" to key code 53"'`, "osascript"],
    [`python3 -c 'import subprocess; subprocess.run(["osascript", "-e", "tell application \\"System Events\\" to keystroke \\"a\\""])'`, "osascript"],
    ["cliclick c:100,200", "cliclick"],
    ["sudo -u root cliclick kd:cmd t:v", "cliclick"],
    ["echo ok && cliclick c:10,20", "cliclick"],
    ["xdotool key Return", "xdotool"],
    ["ydotool click 0xC0", "ydotool"],
    ["wtype hello", "wtype"],
    ["AutoHotkey64.exe macro.ahk", "autohotkey64"],
    ["sh -lc \"cliclick c:10,20\"", "cliclick"],
    ["node -e 'require(\"child_process\").execSync(\"cliclick c:1,2\")'", "cliclick"],
    [`powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('hi')"`, "SendKeys"],
    [`pwsh -c "$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys('a')"`, "WScript.Shell"],
  ];

  for (const [cmd, expected] of blocked) {
    const hit = detectBlockedGuiCommand(cmd);
    assert.ok(hit, `expected blocked: ${cmd}`);
    assert.equal(hit.command.toLowerCase(), expected.toLowerCase(), `command mismatch for ${cmd}`);
  }
});

test("allows cua-driver, screencapture, non-UI osascript, and non-executing mentions", () => {
  const allowed = [
    "cua-driver call list_windows '{}'",
    "cua-driver call click '{\"pid\":123,\"window_id\":456,\"element_token\":\"s1:2\"}'",
    "screencapture -x /tmp/shot.png",
    "screencapture -l 12551 -x /tmp/window.png && ls -lh /tmp/window.png",
    // Legitimate non-UI osascript stays allowed
    `osascript -e 'display notification "Build finished" with title "Rubato"'`,
    `osascript -e 'tell application "Notes" to get name of every note'`,
    `osascript -e 'tell application "Finder" to get POSIX path of (selection as alias)'`,
    `osascript -e 'return 1 + 1'`,
    // Non-executing mentions
    "rg -n 'osascript|cliclick|System Events' harness/",
    "grep -rn keystroke src/",
    "git commit -m 'Block blind osascript System Events keystroke hacks'",
    "echo 'do not use cliclick or System Events'",
    "# osascript System Events comment\nls -la",
  ];

  for (const cmd of allowed) {
    assert.equal(detectBlockedGuiCommand(cmd), null, `expected allowed: ${cmd}`);
  }
});

test("detectBlockedGuiEvalCode blocks direct subprocess blind GUI execution while allowing non-UI osascript & inspection", () => {
  assert.ok(detectBlockedGuiEvalCode(`execSync("osascript -e 'tell application \\"System Events\\" to key code 36'")`));
  assert.ok(detectBlockedGuiEvalCode(`spawn("/usr/bin/cliclick", ["c:1,2"])`));
  assert.ok(detectBlockedGuiEvalCode(`subprocess.run(["osascript", "-e", "tell application \"System Events\" to keystroke \"a\""])`));
  assert.ok(detectBlockedGuiEvalCode(`os.system("xdotool key Return")`));
  assert.ok(detectBlockedGuiEvalCode(`execSync("powershell -c '[System.Windows.Forms.SendKeys]::SendWait(1)'")`));

  assert.equal(detectBlockedGuiEvalCode(`execSync("osascript -e 'display notification \\"done\\"'")`), null);
  assert.equal(detectBlockedGuiEvalCode(`const re = /System Events|cliclick/; return re.test("foo");`), null);
  assert.equal(detectBlockedGuiEvalCode(`await tool.bash({ command: "cua-driver call list_windows '{}'" });`), null);
  assert.equal(detectBlockedGuiEvalCode(`await tool.bash({ command: "screencapture -x /tmp/a.png" });`), null);
});

test("guiCommandGuardExtension blocks bash, bash_input, and eval tool calls", () => {
  let handler = null;
  const pi = { on(event, fn) { if (event === "tool_call") handler = fn; } };
  createGuiCommandGuardExtension()(pi);
  assert.equal(typeof handler, "function");

  const bashBlocked = handler({ toolName: "bash", input: { command: `osascript -e 'tell application "System Events" to key code 36'` } });
  assert.equal(bashBlocked?.block, true);
  assert.match(bashBlocked.reason, /computer_use|cua-driver/);
  assert.match(bashBlocked.reason, /screencapture/);

  const bashInputBlocked = handler({ toolName: "bash_input", input: { data: "cliclick c:1,2\n" } });
  assert.equal(bashInputBlocked?.block, true);

  const evalBlocked = handler({ toolName: "eval", input: { code: `execSync("osascript -e 'tell application \\"System Events\\" to click button 1'")` } });
  assert.equal(evalBlocked?.block, true);

  assert.equal(handler({ toolName: "bash", input: { command: `osascript -e 'display notification "hi"'` } }), undefined);
  assert.equal(handler({ toolName: "bash", input: { command: "screencapture -x /tmp/a.png" } }), undefined);
  assert.equal(handler({ toolName: "bash", input: { command: "cua-driver call list_windows '{}'" } }), undefined);
  assert.equal(handler({ toolName: "read", input: { path: "osascript.txt" } }), undefined);
});

test("gui-command-guard is packaged in toolPolicyFeature and registered in all 3 bootstrap paths", () => {
  assert.ok(BLOCKED_GUI_COMMANDS.includes("cliclick"));
  assert.ok(toolPolicyFeature.files.some((f) => f.path.endsWith("/gui-command-guard.mjs")));

  const bootstrapPath = fileURLToPath(new URL("../rubato-components/bootstrap.mjs", import.meta.url));
  const bootstrapSrc = readFileSync(bootstrapPath, "utf8");
  const matches = bootstrapSrc.match(/name:\s*"rubato-gui-command-guard"/g) ?? [];
  assert.equal(matches.length, 3, "must be registered in bridge, main, and child extension factory lists");
});

function guardFor(env, cwd) {
  let handler;
  createGuiCommandGuardExtension({ env })({ on: (_, fn) => { handler = fn; } });
  return (toolName, input) => handler({ toolName, input }, { cwd });
}

test("packaged edit guard covers Windows casing, traversal, aliases, multi-file patches and move destinations", () => {
  const guard = guardFor({ RUBATO_BUNDLE_DIR: "C:\\App\\Rubato\\rt\\abc" }, "C:\\App\\workspace");
  const file = "../RUBATO/rt/abc/engine/../worker.mjs";
  for (const [tool, input] of [
    ["edit", { path: file }], ["write", { path: "c:/app/rubato/rt/ABC/new" }], ["write_file", { file_path: file }],
    ["MultiEdit", { edits: [{ path: "allowed" }, { filePath: file }] }], ["multi_edit", { path: file }],
    ["apply_patch", { input: `*** Begin Patch\n*** Add File: ok\n+x\n*** Delete File: ${file}\n*** End Patch` }],
    ["functions.apply_patch", `*** Begin Patch\n*** Update File: ok\n*** Move to: ${file}\n*** End Patch`],
  ]) {
    const result = guard(tool, input);
    assert.equal(result?.block, true, tool);
    assert.match(result.reason, /read-only.*integrity/);
  }
  assert.equal(guard("read", { path: file }), undefined);
  assert.equal(guard("write", { path: "notes" }), undefined);
  assert.equal(guard("Edit", { path: "C:/App/Rubato/rt/abcdef/file" }), undefined);
});

test("engine path protects only a packaged ancestor, including new files under directory links", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "rb-edit-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bundle = join(cwd, "bundle");
  const engine = join(bundle, "engine", "pi");
  mkdirSync(engine, { recursive: true });
  const guard = guardFor({ RUBATO_PI_ENGINE_DIR: engine }, cwd);
  assert.equal(guard("write", { path: join(engine, "worker") }), undefined);
  writeFileSync(join(bundle, "bundle.json"), "{}");
  symlinkSync(engine, join(cwd, "alias"), "junction");
  assert.equal(guard("write", { path: "alias/new" })?.block, true);
  assert.equal(guard("edit", { path: "bundle/bundle.json" })?.block, true);
  assert.equal(guard("edit", { path: "workspace/worker" }), undefined);
});
