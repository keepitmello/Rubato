import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
// The modules in COMPANION_RUNTIME_FILES live canonically in
// `harness/companion/`. They are staged directly from `harness/companion/` via `sourcePath` (with
// regular 1-line ESM re-export files beside this module for direct source-tree imports) so zero git
// symlinks are needed on Windows, macOS, or Linux.
const LOCAL_RUNTIME_FILES = Object.freeze([
  "index.mjs",
  "call.mjs",
  "recent-user-words.mjs",
  "prompt-piece-reminder.mjs",
  "dispatch-reminder.mjs",
  "external-dig-reminder.mjs",
  "source-clues.mjs",
  "apps-tool.mjs",
]);
const COMPANION_RUNTIME_FILES = Object.freeze([
  "registry.mjs",
  "home.mjs",
  "pieces.mjs",
  "presentation-markdown.mjs",
  "presentations.mjs",
  "settlement.mjs",
  "inbox.mjs",
  "world.mjs",
  "schedule.mjs",
  "reply-targets.mjs",
]);

export const patches = Object.freeze([]);
export const files = Object.freeze([
  ...LOCAL_RUNTIME_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/companion-home/${name}`,
    sourcePath: fileURLToPath(new URL(`./${name}`, import.meta.url)),
  })),
  ...COMPANION_RUNTIME_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/companion-home/${name}`,
    sourcePath: fileURLToPath(new URL(`../../../companion/${name}`, import.meta.url)),
  })),
  Object.freeze({
    target: "runtime",
    version: VERSION,
    path: "rubato-features/companion-home/device-client.mjs",
    sourcePath: fileURLToPath(new URL("../../../t3-integration/src/device-client.mjs", import.meta.url)),
  }),
]);

export const companionHomeFeature = Object.freeze({ id: "companion-home", patches, files });
export const feature = companionHomeFeature;
export default companionHomeFeature;
