import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const RUNTIME_FILES = Object.freeze([
  "index.mjs",
  "instructions.mjs",
  "todo.mjs",
  "role-prompt.mjs",
  "elapsed-time.mjs",
  "plain-reply.mjs",
  "handoff-return.mjs",
  "broken-env.mjs",
  "THIRD_PARTY_NOTICES.md",
]);

// The `system_prompt` event these handlers use is the session-prompt feature's engine patch.
export const patches = Object.freeze([]);
export const files = Object.freeze(RUNTIME_FILES.map((name) => Object.freeze({
  target: "runtime",
  version: VERSION,
  path: `rubato-features/prompt-rules/${name}`,
  sourcePath: fileURLToPath(new URL(`./${name}`, import.meta.url)),
})));

export const promptRulesFeature = Object.freeze({ id: "prompt-rules", patches, files });
export const feature = promptRulesFeature;
export default promptRulesFeature;
