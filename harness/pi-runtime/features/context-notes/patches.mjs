import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";

const source = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const ownedFile = (path, sourcePath) => Object.freeze({
  target: "package",
  packageName: PACKAGE_NAME,
  version: PACKAGE_VERSION,
  path,
  sourcePath,
});

const contextNoteSources = Object.freeze([
  "checkpoint.mjs",
  "config.mjs",
  "continuity.mjs",
  "controller.mjs",
  "engine-gate.mjs",
  "handoff.mjs",
  "history-source.mjs",
  "journal.mjs",
  "mode-policy.mjs",
  "protocol.mjs",
  "request-budget.mjs",
  "reminder.mjs",
  "self-history.mjs",
  "store.mjs",
  "tools.mjs",
]);

export const patches = Object.freeze([]);

// config.mjs + engine-gate.mjs + the installer are forked from harness/rubato-pi
// so in-process children can bind mode per session without writing process.env.
// Other context-notes sources stay the product copies.

export const files = Object.freeze([
  ownedFile("dist/rubato-features/context-notes/extension.mjs", source("./extension.mjs")),
  ownedFile(
    "dist/rubato-features/context-notes/src/extensions/context-notes.mjs",
    source("./src/extensions/context-notes.mjs"),
  ),
  ...contextNoteSources.map((path) => ownedFile(
    `dist/rubato-features/context-notes/src/context-notes/${path}`,
    source(path === "config.mjs" || path === "engine-gate.mjs"
      ? `./src/context-notes/${path}`
      : `../../../rubato-pi/src/context-notes/${path}`),
  )),
  ownedFile("dist/rubato-features/context-notes/src/role-contract.mjs", source("../../../rubato-pi/src/role-contract.mjs")),
  // Per-model context lines, shared byte-for-byte with the server-compaction wire.
  ownedFile(
    "dist/rubato-features/context-notes/src/context-notes/context-budget.mjs",
    source("../../../rubato-pi/src/context-budget.mjs"),
  ),
  // Model-core helpers used by the Dream handoff compiler when staged in the Pi package.
  ownedFile(
    "dist/rubato-features/context-notes/src/model-core/agy-accounts.mjs",
    source("../../../../packages/model-core/src/agy-accounts.mjs"),
  ),
  ownedFile(
    "dist/rubato-features/context-notes/src/model-core/agy-acp-run.mjs",
    source("../../../../packages/model-core/src/agy-acp-run.mjs"),
  ),
  ownedFile(
    "dist/rubato-features/context-notes/src/model-core/dream-defaults.mjs",
    source("../../../../packages/model-core/src/dream-defaults.mjs"),
  ),
]);

export const feature = Object.freeze({ id: "context-notes", patches, files });
