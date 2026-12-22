import { fileURLToPath } from "node:url";

import { patches as compactionPatches } from "./patches.mjs";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const RUNTIME_FILES = Object.freeze([
  "index.mjs",
  "extension.mjs",
  "policy.mjs",
  "idle.mjs",
  "auto-compact.mjs",
  "circuit-breaker.mjs",
  "threshold.mjs",
  "openai-remote-model.mjs",
  "openai-remote.mjs",
  "notes-flag.mjs",
  "guidance.mjs",
  "anthropic-server-compaction.mjs",
  "anthropic-server-compaction-wire.mjs",
  "compact-now.mjs",
  "patches.mjs",
  "relationship.md",
  "THIRD_PARTY_NOTICES.md",
]);

const source = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const runtimeFile = (name) => Object.freeze({
  target: "runtime",
  version: VERSION,
  path: `rubato-features/compaction/${name}`,
  sourcePath: source(`./${name}`),
});
const packageFile = (packageName, path, relative) => Object.freeze({
  target: "package",
  packageName,
  version: VERSION,
  path,
  sourcePath: source(relative),
});

// context-budget.mjs is owned by rubato-pi (the notes controller and providers use the
// same file). The copy in this directory only re-exports it for source-tree imports.
const CONTEXT_BUDGET_SOURCE = "../../../rubato-pi/src/context-budget.mjs";
const CLAUDE_CODE_IDENTITY_SOURCE = "../../../rubato-pi/src/claude-code-identity.mjs";

export const patches = compactionPatches;
const STATUSLINE_RUNTIME_FILES = Object.freeze([
  "brand.mjs",
  "speed-index.mjs",
  "cursor-grok-fast.mjs",
  "statusline.mjs",
]);

export const files = Object.freeze([
  ...RUNTIME_FILES.map(runtimeFile),
  ...STATUSLINE_RUNTIME_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/compaction/${name}`,
    sourcePath: source(`../statusline/${name}`),
  })),
  Object.freeze({
    target: "runtime",
    version: VERSION,
    path: "rubato-features/compaction/model-label.mjs",
    sourcePath: source("../../../../packages/model-core/src/model-label.mjs"),
  }),
  Object.freeze({ ...runtimeFile("context-budget.mjs"), sourcePath: source(CONTEXT_BUDGET_SOURCE) }),
  Object.freeze({ ...runtimeFile("companion-home.mjs"), sourcePath: source("../../../companion/home.mjs") }),
  packageFile("@earendil-works/pi-ai", "dist/rubato-features/compaction/context-budget.mjs", CONTEXT_BUDGET_SOURCE),
  packageFile("@earendil-works/pi-coding-agent", "dist/rubato-features/compaction/threshold.mjs", "./threshold.mjs"),
  packageFile("@earendil-works/pi-coding-agent", "dist/rubato-features/compaction/request-budget.mjs", "../../../rubato-pi/src/context-notes/request-budget.mjs"),
  packageFile("@earendil-works/pi-coding-agent", "dist/rubato-features/compaction/guidance.mjs", "./guidance.mjs"),
  packageFile("@earendil-works/pi-ai", "dist/rubato-features/compaction/notes-flag.mjs", "./notes-flag.mjs"),
  packageFile("@earendil-works/pi-ai", "dist/rubato-features/compaction/guidance.mjs", "./guidance.mjs"),
  packageFile("@earendil-works/pi-ai", "dist/rubato-features/compaction/anthropic-server-compaction.mjs", "./anthropic-server-compaction.mjs"),
  packageFile("@earendil-works/pi-ai", "dist/rubato-features/compaction/anthropic-server-compaction-wire.mjs", "./anthropic-server-compaction-wire.mjs"),
  packageFile("@earendil-works/pi-ai", "dist/rubato-features/compaction/claude-code-identity.mjs", CLAUDE_CODE_IDENTITY_SOURCE),
]);

export const compactionFeature = Object.freeze({ id: "compaction", patches, files });
export const feature = compactionFeature;
export default compactionFeature;
