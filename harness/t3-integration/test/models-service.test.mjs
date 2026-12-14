import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createModelsService, handleModelsRequest } from "../src/models/service.mjs";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SETTINGS_DIR = join(TEST_DIR, "../overlay/apps/web/src/components/settings");

test("models service reads/writes guide model and resets to auto on null", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rubato-models-svc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, "guide.json");
  const service = createModelsService({ configPath, env: { HOME: dir } });

  const s0 = await service.handle("guide-status");
  assert.equal(s0.model, null);
  assert.equal(s0.effectiveModel, null);

  const s1 = await service.handle("guide-update", { model: "openai-codex/gpt-6-luna" });
  assert.equal(s1.model, "openai-codex/gpt-6-luna");
  assert.equal(s1.effectiveModel, "openai-codex/gpt-6-luna");

  const res = await handleModelsRequest(
    service,
    new Request("http://local/rubato/models/guide-update", {
      method: "POST",
      body: JSON.stringify({ model: null }),
    }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.model, null);
});

test("models service reads, saves and resets the agent allocation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rubato-models-alloc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const allocationPath = join(dir, "agent-allocation.json");
  const service = createModelsService({ allocationPath, connected: new Set(["anthropic"]), env: { HOME: dir } });

  const fresh = await service.handle("allocation-status");
  assert.equal(fresh.stored, null);
  assert.deepEqual(fresh.allocation.seats.leadMain.usual, [{ model: "anthropic/claude-opus-5-5", effort: "high" }]);

  const res = await handleModelsRequest(service, new Request("http://local/rubato/models/allocation-update", {
    method: "POST",
    body: JSON.stringify({
      seats: { verifier: { usual: [{ model: "agy/main/gemini-4-neon", effort: "medium" }], reserve: [] } },
      rules: [{ kind: "approval", models: ["anthropic/claude-fable-5-2"] }],
    }),
  }));
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.deepEqual(saved.stored.seats.verifier.usual, [{ model: "agy/main/gemini-4-neon", effort: "medium" }]);
  assert.equal(saved.stored.seats.owner, null);
  assert.deepEqual(JSON.parse(readFileSync(allocationPath, "utf8")).rules, [{ kind: "approval", models: ["anthropic/claude-fable-5-2"] }]);

  const reset = await service.handle("allocation-update", { reset: true });
  assert.equal(reset.stored, null);
  await assert.rejects(service.handle("allocation-update", null), /must be an object/);
});

test("RubatoModelsPage and RubatoOnboardingPage use ProviderModelPicker + TraitsPicker for default model and show computer-use auto model name", () => {
  const modelsPage = readFileSync(join(SETTINGS_DIR, "RubatoModelsPage.tsx"), "utf8");
  const onboardingPage = readFileSync(join(SETTINGS_DIR, "RubatoOnboardingPage.tsx"), "utf8");

  for (const [name, source] of [
    ["RubatoModelsPage.tsx", modelsPage],
    ["RubatoOnboardingPage.tsx", onboardingPage],
  ]) {
    assert.match(source, /<ProviderModelPicker\b/, `${name} must use ProviderModelPicker`);
    assert.match(source, /<TraitsPicker\b/, `${name} must use TraitsPicker for effort adjustment`);
    assert.doesNotMatch(
      source,
      /defaultModelSelection:\s*\{\s*instanceId:\s*["']rubato["']/,
      `${name} must not hardcode instanceId: "rubato" for defaultModelSelection`,
    );
  }

  assert.match(modelsPage, /const updateComputerUse = async/, "RubatoModelsPage must define updateComputerUse");
  const cuSectionIdx = modelsPage.indexOf('id="rubato-computer-use-models"');
  assert.ok(cuSectionIdx > 0, "Computer use models section must exist");
  const nextSectionIdx = modelsPage.indexOf('id="rubato-worker-models"', cuSectionIdx);
  assert.ok(nextSectionIdx > cuSectionIdx, "Helper workers section must follow Computer use section");
  const cuSection = modelsPage.slice(cuSectionIdx, nextSectionIdx);
  assert.match(cuSection, /Auto · \$\{nameOf\(autoSlug\)\}/, "Computer use trigger must show resolved auto model name");
  assert.match(cuSection, /Auto \(\$\{nameOf\(autoSlug\)\}\)/, "Computer use Auto option must show resolved auto model name");
});

test("settings pages avoid missing imports and continuous scroll-lag triggers", () => {
  const overlayRoot = join(TEST_DIR, "../overlay/apps/web/src");
  const permissionsPage = readFileSync(join(SETTINGS_DIR, "RubatoPermissionsSettings.tsx"), "utf8");
  const modelsPage = readFileSync(join(SETTINGS_DIR, "RubatoModelsPage.tsx"), "utf8");
  const onboardingPage = readFileSync(join(SETTINGS_DIR, "RubatoOnboardingPage.tsx"), "utf8");
  const projectRail = readFileSync(join(overlayRoot, "components/sidebar/RubatoProjectRail.tsx"), "utf8");
  const layoutEdits = readFileSync(join(TEST_DIR, "../settings-layout-edits.mjs"), "utf8");

  assert.match(
    permissionsPage,
    /import\s+\{[^}]*\buseNavigate\b[^}]*\}\s+from\s+"@tanstack\/react-router"/,
    "RubatoPermissionsSettings must import useNavigate",
  );
  assert.doesNotMatch(modelsPage, /\bsortProviderInstanceEntries\b/);
  assert.doesNotMatch(onboardingPage, /\bsortProviderInstanceEntries\b/);
  assert.match(modelsPage, /\bproviderInstanceEntriesFor\b/);
  assert.match(onboardingPage, /\bproviderInstanceEntriesFor\b/);
  assert.doesNotMatch(onboardingPage, /RubatoOnboardingDot[\s\S]*?animate-pulse/);
  assert.doesNotMatch(projectRail, /SettingsIcon[^>]*animate-pulse/);
  assert.match(layoutEdits, /scrollbar-gutter-both flex-1 overflow-y-auto/);
  assert.match(layoutEdits, /useMemo\([\s\S]*?targetId, highlightTarget, onTargetHandled/);
});

test("macOS permission checks use non-prompting Automation API and resolved CuaDriver binary", () => {
  const desktopPerm = readFileSync(
    join(TEST_DIR, "../overlay/apps/desktop/src/permissions/RubatoPermissions.ts"),
    "utf8",
  );
  const onboardingSvc = readFileSync(join(TEST_DIR, "../src/onboarding/service.mjs"), "utf8");

  assert.match(desktopPerm, /AEDeterminePermissionToAutomateTarget/);
  assert.match(desktopPerm, /checkAutomationSilent/);
  assert.match(desktopPerm, /cuaJson</);
  assert.match(onboardingSvc, /resolveCuaDriverBin/);
  assert.match(onboardingSvc, /\/Applications\/CuaDriver\.app\/Contents\/MacOS\/cua-driver/);
});

test("Permissions & Computer Use page and IPC stay available on Windows", () => {
  const desktopPerm = readFileSync(
    join(TEST_DIR, "../overlay/apps/desktop/src/permissions/RubatoPermissions.ts"),
    "utf8",
  );
  const permissionsPage = readFileSync(join(SETTINGS_DIR, "RubatoPermissionsSettings.tsx"), "utf8");
  const permEdits = readFileSync(join(TEST_DIR, "../permission-edits.mjs"), "utf8");
  const onboardingSvc = readFileSync(join(TEST_DIR, "../src/onboarding/service.mjs"), "utf8");

  assert.doesNotMatch(desktopPerm, /attachRubatoPermissions[\s\S]*?if \(process\.platform !== "darwin"\) return;/);
  assert.match(desktopPerm, /CUA_INSTALLER_WIN/);
  assert.match(desktopPerm, /Programs", "Cua", "cua-driver", "bin", "cua-driver\.exe"/);
  assert.doesNotMatch(permissionsPage, /if \(!bridge \|\| !isMac\)/);
  assert.match(permissionsPage, /if \(!isMac\)/);
  assert.doesNotMatch(permEdits, /macOnly:\s*true/);
  assert.match(onboardingSvc, /Programs', 'Cua', 'cua-driver', 'bin'/);
});

test("RubatoModelsPage leads with New conversations default model and wires mobile Default model", () => {
  const modelsPage = readFileSync(join(SETTINGS_DIR, "RubatoModelsPage.tsx"), "utf8");
  const defaultIdx = modelsPage.indexOf('id="rubato-default-model"');
  const allocIdx = modelsPage.indexOf("<RubatoAgentAllocationSection");
  assert.ok(defaultIdx > 0, "New conversations default model section must exist");
  assert.ok(allocIdx > 0, "Agent allocation section must exist");
  assert.ok(defaultIdx < allocIdx, "Default model section must appear above Agent allocation");

  const allocView = readFileSync(join(SETTINGS_DIR, "RubatoAgentAllocation.tsx"), "utf8");
  assert.match(allocView, /resolveAllocationModelName/);
  assert.match(allocView, /SeatValueSummary/);
  assert.match(allocView, /RubatoStatusTag/);

  const mobileEdits = readFileSync(join(TEST_DIR, "../mobile/default-model-edits.mjs"), "utf8");
  assert.match(mobileEdits, /DefaultModelSettingsSection/);
  assert.match(mobileEdits, /"defaultModelSelection"/);
});
