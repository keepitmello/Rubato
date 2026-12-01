import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_MODEL_ORDER, catalogSlugs } from "../../../../packages/model-core/src/product-model-catalog.mjs";

// 로그인된 프로바이더가 없을 때 설치기가 시드하는 폴백 모델은 제품 카탈로그의 첫 모델이다.
const DEFAULT_MODEL = catalogSlugs()[0];

// `install-gui.sh --apply` runs on every `rubato restart` and every
// `rubato update`, and write-gui-settings.mjs is the step inside it that
// touches the app's own settings file. It used to overwrite the model
// selections outright, so each restart put the default model back to
// xai/grok-4.7 and dropped the reasoning effort the user had chosen. What the
// installer owns is the wiring (driver, bridge path, descriptor path); the
// preferences belong to whoever is using the app.
const script = fileURLToPath(new URL("../../../t3-integration/write-gui-settings.mjs", import.meta.url));

function writeSettings(t, existing, auth = null) {
  const root = mkdtempSync(join(tmpdir(), "rubato-gui-settings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const userdata = join(root, "userdata");
  mkdirSync(userdata, { recursive: true });
  if (existing) writeFileSync(join(userdata, "settings.json"), JSON.stringify(existing, null, 2));
  const agentDir = join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  if (auth) writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth, null, 2));
  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      RUBATO_GUI_T3_HOME: root,
      RUBATO_GUI_BRIDGE: "/repo/harness/t3-integration/src/bridge.mjs",
      RUBATO_GUI_DESCRIPTOR: "/home/.rubato-pi/agent/server/connection.json",
      RUBATO_GUI_CATALOGUE: "/home",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return {
    settings: JSON.parse(readFileSync(join(userdata, "settings.json"), "utf8")),
    clientPath: join(userdata, "client-settings.json"),
  };
}

test("a first install gets a working default model", (t) => {
  const { settings } = writeSettings(t, null);
  assert.equal(settings.defaultModelSelection.instanceId, "rubato");
  assert.equal(settings.defaultModelSelection.model, DEFAULT_MODEL);
  // The keys must exist: an absent textGenerationModelSelection decodes to
  // codex and pulls a driver we just turned off back onto the screen.
  assert.ok(settings.textGenerationModelSelection);
  assert.ok(settings.sourceControlWriterModelSelection);
  assert.equal(settings.providers.codex.enabled, false);
});

test("a reinstall keeps the model the user chose, options and all", (t) => {
  const chosen = {
    instanceId: "rubato",
    model: "anthropic/claude-opus-5",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const { settings } = writeSettings(t, { defaultModelSelection: chosen });
  assert.deepEqual(settings.defaultModelSelection, chosen);
  // Thread titles and commit messages are errands: they get the cheap model,
  // not whatever expensive one the user picked for the conversation.
  assert.equal(settings.textGenerationModelSelection.model, DEFAULT_MODEL);
  assert.equal(settings.sourceControlWriterModelSelection.model, DEFAULT_MODEL);
});

test("a reinstall keeps an errand model the user set by hand", (t) => {
  const mine = { instanceId: "rubato", model: "anthropic/claude-haiku-5-5" };
  const { settings } = writeSettings(t, { textGenerationModelSelection: mine });
  assert.deepEqual(settings.textGenerationModelSelection, mine);
});

test("a reinstall leaves a provider the user turned on alone", (t) => {
  const { settings } = writeSettings(t, { providers: { codex: { enabled: true } } });
  assert.equal(settings.providers.codex.enabled, true);
  // Untouched kinds still have to be present and off.
  assert.equal(settings.providers.claudeAgent.enabled, false);
});

test("a reinstall leaves a provider instance the user made alone", (t) => {
  const { settings } = writeSettings(t, {
    providerInstances: {
      mine: { driver: "codex", enabled: true },
      "rubato-pi": { driver: "rubato-pi", enabled: true },
    },
  });
  assert.equal(settings.providerInstances.mine.enabled, true);
  // Our own older instance is the one that gets retired: two of the same
  // driver show the same models twice.
  assert.equal(settings.providerInstances["rubato-pi"].enabled, false);
  assert.equal(settings.providerInstances.rubato.enabled, true);
});

test("wiring is rewritten every time, because the repo can move", (t) => {
  const { settings } = writeSettings(t, {
    providerInstances: { rubato: { driver: "rubato-pi", enabled: true, config: { bridgeModule: "/old/bridge.mjs" } } },
  });
  assert.equal(settings.providerInstances.rubato.config.bridgeModule, "/repo/harness/t3-integration/src/bridge.mjs");
});

test("model order follows the catalog, because the app has no screen to reorder Rubato models", (t) => {
  // 예전 설치가 넣은 사본: 5.1 자리가 남아 있고, 그 뒤 세대 교체로 5.2 가 끝에 붙었다.
  const { settings } = writeSettings(t, {
    providerModelPreferences: {
      rubato: {
        hiddenModels: ["xai/grok-4.7"],
        modelOrder: ["anthropic/claude-fable-5-1", "anthropic/claude-opus-5-5", ...catalogSlugs().slice(1).reverse()],
      },
    },
  });
  assert.deepEqual(settings.providerModelPreferences.rubato.modelOrder, catalogSlugs());
  assert.deepEqual(settings.providerModelPreferences.rubato.hiddenModels, ["xai/grok-4.7"]);
});

function rerun(clientPath) {
  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      RUBATO_GUI_T3_HOME: clientPath.replace("/userdata/client-settings.json", ""),
      RUBATO_GUI_BRIDGE: "/repo/harness/t3-integration/src/bridge.mjs",
      RUBATO_GUI_DESCRIPTOR: "/home/.rubato-pi/agent/server/connection.json",
      RUBATO_GUI_CATALOGUE: "/home",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(readFileSync(clientPath, "utf8"));
}

// A first install opens on the new sidebar, where the project rail and the home
// project row live (project-rail-edits.mjs), with running threads folded into
// the Working shelf.
test("a first install gets the new sidebar with the Working shelf", (t) => {
  const first = writeSettings(t, null);
  const client = JSON.parse(readFileSync(first.clientPath, "utf8"));
  assert.equal(client.legacySidebarEnabled, false);
  assert.equal(client.sidebarWorkingShelfEnabled, true);
  assert.equal(client.contextWindowMeterEnabled, true);
});

// An install that took revision 1 had the legacy sidebar turned on; revision 2
// moves it to the new sidebar once and leaves its other values alone.
test("an install on revision 1 moves to the new sidebar once", (t) => {
  const first = writeSettings(t, null);
  const stamp = first.clientPath.replace("client-settings.json", ".rubato-gui-settings");
  writeFileSync(stamp, JSON.stringify({ revision: 1 }));
  writeFileSync(
    first.clientPath,
    JSON.stringify({ legacySidebarEnabled: true, contextWindowMeterEnabled: false, fontSizeTerminal: 18 }),
  );
  const upgraded = rerun(first.clientPath);
  assert.equal(upgraded.legacySidebarEnabled, false);
  assert.equal(upgraded.sidebarWorkingShelfEnabled, true);
  // Revision 1's values are not pushed again: the user had turned the meter off.
  assert.equal(upgraded.contextWindowMeterEnabled, false);
  assert.equal(upgraded.fontSizeTerminal, 18);
});

// Fonts, themes and the rest of client-settings.json are values we never set.
// Rewriting a file we did not change has nothing to gain and a reader/writer
// race to lose.
test("client settings are not rewritten once the recommended set was applied", (t) => {
  const first = writeSettings(t, null);
  const stamped = JSON.parse(readFileSync(first.clientPath, "utf8"));
  writeFileSync(first.clientPath, JSON.stringify({ ...stamped, fontSizeTerminal: 18, legacySidebarEnabled: true }));
  const after = rerun(first.clientPath);
  assert.equal(after.fontSizeTerminal, 18);
  // Turned back on on purpose; an update does not turn it off again.
  assert.equal(after.legacySidebarEnabled, true);
});

test("a first install seeds defaultModelSelection from a connected provider in auth.json", (t) => {
  const { settings } = writeSettings(t, null, {
    anthropic: { access: "tok-test" },
  });
  assert.equal(settings.defaultModelSelection.instanceId, "rubato");
  assert.equal(settings.defaultModelSelection.model, `anthropic/${PRODUCT_MODEL_ORDER.anthropic[0]}`);
});
