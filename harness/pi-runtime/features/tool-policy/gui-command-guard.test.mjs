import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  BLOCKED_GUI_COMMANDS,
  createGuiCommandGuardExtension,
  detectBlockedGuiCommand,
  detectBlockedGuiEvalCode,
} from "./gui-command-guard.mjs";
import { toolPolicyFeature } from "./feature.mjs";

test("blocks direct and wrapped non-cua-driver GUI automation commands", () => {
  const blocked = [
    [`osascript -e 'tell application "KakaoTalk" to activate'`, "osascript"],
    ["/usr/bin/osascript script.scpt", "osascript"],
    ["env FOO=1 osascript -e 'beep'", "osascript"],
    ["sudo -u root osascript -e 'beep'", "osascript"],
    ["echo ok && osascript -e 'beep'", "osascript"],
    ["printf '%s' hi | pbcopy; osascript -e 'key code 9'", "osascript"],
    ["OUT=$(osascript -e 'return 1')", "osascript"],
    ["cliclick c:100,200", "cliclick"],
    ["automator my.workflow", "automator"],
    ["xdotool key Return", "xdotool"],
    ["ydotool click 0xC0", "ydotool"],
    ["wtype hello", "wtype"],
    ["AutoHotkey64.exe macro.ahk", "autohotkey64"],
    ["bash -c 'osascript -e beep'", "osascript"],
    ["sh -lc \"cliclick c:10,20\"", "cliclick"],
    ["python3 -c 'import subprocess; subprocess.run([\"osascript\", \"-e\", \"beep\"])'", "osascript"],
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

test("allows cua-driver, screencapture, and non-executing mentions", () => {
  const allowed = [
    "cua-driver call list_windows '{}'",
    "cua-driver call click '{\"pid\":123,\"window_id\":456,\"element_token\":\"s1:2\"}'",
    "screencapture -x /tmp/shot.png",
    "screencapture -l 12551 -x /tmp/window.png && ls -lh /tmp/window.png",
    "rg -n 'osascript|cliclick' harness/",
    "grep -rn osascript src/",
    "git commit -m 'Block osascript and cliclick structurally'",
    "echo 'do not use osascript or cliclick'",
    "# osascript comment line\nls -la",
    "node --test harness/pi-runtime/features/tool-policy/gui-command-guard.test.mjs",
  ];

  for (const cmd of allowed) {
    assert.equal(detectBlockedGuiCommand(cmd), null, `expected allowed: ${cmd}`);
  }
});

test("detectBlockedGuiEvalCode blocks direct subprocess GUI execution while allowing inspection", () => {
  assert.ok(detectBlockedGuiEvalCode(`execSync("osascript -e 'beep'")`));
  assert.ok(detectBlockedGuiEvalCode(`spawn("/usr/bin/cliclick", ["c:1,2"])`));
  assert.ok(detectBlockedGuiEvalCode(`subprocess.run(["osascript", "-e", "beep"])`));
  assert.ok(detectBlockedGuiEvalCode(`os.system("xdotool key Return")`));
  assert.ok(detectBlockedGuiEvalCode(`execSync("powershell -c '[System.Windows.Forms.SendKeys]::SendWait(1)'")`));

  assert.equal(detectBlockedGuiEvalCode(`const re = /osascript|cliclick/; return re.test("foo");`), null);
  assert.equal(detectBlockedGuiEvalCode(`await tool.bash({ command: "cua-driver call list_windows '{}'" });`), null);
  assert.equal(detectBlockedGuiEvalCode(`await tool.bash({ command: "screencapture -x /tmp/a.png" });`), null);
});

test("guiCommandGuardExtension blocks bash, bash_input, and eval tool calls", () => {
  let handler = null;
  const pi = { on(event, fn) { if (event === "tool_call") handler = fn; } };
  createGuiCommandGuardExtension()(pi);
  assert.equal(typeof handler, "function");

  const bashBlocked = handler({ toolName: "bash", input: { command: "osascript -e 'beep'" } });
  assert.equal(bashBlocked?.block, true);
  assert.match(bashBlocked.reason, /computer_use|cua-driver/);
  assert.match(bashBlocked.reason, /screencapture/);

  const bashInputBlocked = handler({ toolName: "bash_input", input: { data: "cliclick c:1,2\n" } });
  assert.equal(bashInputBlocked?.block, true);

  const evalBlocked = handler({ toolName: "eval", input: { code: 'execSync("osascript -e beep")' } });
  assert.equal(evalBlocked?.block, true);

  assert.equal(handler({ toolName: "bash", input: { command: "screencapture -x /tmp/a.png" } }), undefined);
  assert.equal(handler({ toolName: "bash", input: { command: "cua-driver call list_windows '{}'" } }), undefined);
  assert.equal(handler({ toolName: "read", input: { path: "osascript.txt" } }), undefined);
});

test("gui-command-guard is packaged in toolPolicyFeature and registered in all 3 bootstrap paths", () => {
  assert.ok(BLOCKED_GUI_COMMANDS.includes("osascript"));
  assert.ok(toolPolicyFeature.files.some((f) => f.path.endsWith("/gui-command-guard.mjs")));

  const bootstrapPath = fileURLToPath(new URL("../rubato-components/bootstrap.mjs", import.meta.url));
  const bootstrapSrc = readFileSync(bootstrapPath, "utf8");
  const matches = bootstrapSrc.match(/name:\s*"rubato-gui-command-guard"/g) ?? [];
  assert.equal(matches.length, 3, "must be registered in bridge, main, and child extension factory lists");
});
