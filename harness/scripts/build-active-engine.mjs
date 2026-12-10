// Build the engine selected for launch.
//
// Since the senpi fallback was retired, resolveLaunchEngine always reports
// pi, so this script has exactly one job: install or refresh the pi
// candidate.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPiEngineReceipt, resolveLaunchEngine } from "../rubato-pi/src/engine-selection.mjs";
import { nodeSatisfiesCandidate, selectNodeForEngine } from "../rubato-pi/src/select-node.mjs";
import { inputFingerprint, sourceFingerprint } from "../pi-runtime/scripts/source-fingerprint.mjs";
import { startSpeedDataUpload } from "../rubato-pi/src/speed-data-auto.mjs";
import { engineRootIsAppOwned, replaceLiveEngine } from "./replace-live-engine.mjs";

const here = dirname(fileURLToPath(import.meta.url));

export async function buildActiveEngine({
  args = [], env = process.env, repoRoot = resolve(here, "../.."),
  update = async () => {
    const { updatePiEngine } = await import("../pi-runtime/scripts/switch-engine.mjs");
    return updatePiEngine({ env });
  },
  startSpeedData = startSpeedDataUpload,
  replaceEngine = replaceLiveEngine,
} = {}) {
  if (args.some((arg) => arg !== "--force" && arg !== "--check") ||
      (args.includes("--force") && args.includes("--check"))) throw new Error("Usage: build-active-engine.mjs [--force|--check]");
  const selection = resolveLaunchEngine({ env });
  // The packaged app's engine follows app releases, not this checkout, so it is never stale
  // here. Comparing it would also always fail: the bundle ships about half the source inputs.
  // --force still reaches replaceEngine, which refuses it out loud.
  const appOwned = engineRootIsAppOwned({ env, root: selection.root });
  let current = appOwned;
  if (!appOwned) {
    const receipt = readPiEngineReceipt(selection.root);
    // A receipt that names its inputs is current while those inputs are; older
    // receipts compare against the whole source tree.
    const fingerprint = receipt?.sourceInputs ? await inputFingerprint(repoRoot, receipt.sourceInputs) : await sourceFingerprint(repoRoot);
    current = selection.engine === "pi" && typeof receipt?.sourceSha256 === "string" && receipt.sourceSha256 === fingerprint;
  }
  if (args.includes("--check")) return current ? 0 : 10;
  // A real rebuild restarts the profile engine onto it (replace-live-engine.mjs); a current
  // install touches neither. Exit 20 means the rebuild was refused inside an engine conversation.
  let code = 0;
  if (args.includes("--force") || !current) code = await replaceEngine({ replace: update, env });
  // Old updaters execute this freshly pulled file on their first update. New
  // updaters own the post-update trigger, so the build must not launch it twice.
  if (env.RUBATO_SPEED_DATA_UPDATE_OWNER !== "1") {
    try { startSpeedData({ env }); } catch { /* Collection must never fail a build. */ }
  }
  return code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  // Install on a supported runtime rather than failing on an older default node.
  if (!args.includes("--check") && !nodeSatisfiesCandidate()) {
    const node = selectNodeForEngine("pi");
    if (!node || !nodeSatisfiesCandidate(node.text)) {
      console.error("Pi build requires Node ^24.15 || >=26");
      process.exitCode = 1;
    } else {
      const child = spawnSync(node.bin, [fileURLToPath(import.meta.url), ...args], { stdio: "inherit" });
      if (child.error) console.error(child.error.message);
      process.exitCode = child.status ?? 1;
    }
  } else {
    buildActiveEngine({ args }).then((code) => { process.exitCode = code; })
      .catch((error) => { console.error(error); process.exitCode = 1; });
  }
}
