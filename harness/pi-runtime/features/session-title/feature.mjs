import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const RUNTIME_FILES = Object.freeze([
  "index.mjs",
  "session-title.mjs",
  "extension.mjs",
]);

const MODEL_CORE_FILES = Object.freeze([
  "agy-accounts.mjs",
  "agy-acp-run.mjs",
]);

export const patches = Object.freeze([]);
export const files = Object.freeze([
  Object.freeze({
    target: "runtime",
    version: VERSION,
    path: "rubato-features/session-title/gateway.mjs",
    sourcePath: fileURLToPath(new URL("../../../t3-integration/src/voice/gateway.mjs", import.meta.url)),
  }),
  ...RUNTIME_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/session-title/${name}`,
    sourcePath: fileURLToPath(new URL(`./${name}`, import.meta.url)),
  })),
  ...MODEL_CORE_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/session-title/model-core/${name}`,
    sourcePath: fileURLToPath(new URL(`../../../../packages/model-core/src/${name}`, import.meta.url)),
  })),
]);

export const sessionTitleFeature = Object.freeze({ id: "session-title", patches, files });
export const feature = sessionTitleFeature;
export default sessionTitleFeature;
