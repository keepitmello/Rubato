import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const RUNTIME_FILES = Object.freeze([
  "index.mjs",
  "extension.mjs",
  "message.mjs",
  "tools.mjs",
  "render.mjs",
  "host-sdk.mjs",
  "side-chat.mjs",
  "agent-allocation.mjs",
  "model-guide-runtime.mjs",
]);

const MODEL_CORE_FILES = Object.freeze([
  "product-model-catalog.mjs",
  "model-label.mjs",
]);

export const patches = Object.freeze([]);
export const files = Object.freeze([
  ...RUNTIME_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/session-link/${name}`,
    sourcePath: fileURLToPath(new URL(`./${name}`, import.meta.url)),
  })),
  // The real catalog sits beside tools.mjs in the stage; the source tree has re-export shims.
  ...MODEL_CORE_FILES.map((name) => Object.freeze({
    target: "runtime",
    version: VERSION,
    path: `rubato-features/session-link/${name}`,
    sourcePath: fileURLToPath(new URL(`../../../../packages/model-core/src/${name}`, import.meta.url)),
  })),
]);

export const sessionLinkFeature = Object.freeze({ id: "session-link", patches, files });
export const feature = sessionLinkFeature;
export default sessionLinkFeature;
