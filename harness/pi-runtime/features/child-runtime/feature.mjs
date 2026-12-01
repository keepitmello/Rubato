import { PI_VERSION } from "../../pi-version.mjs";
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { processTitlePatch } from "./process-title.mjs"

const featureDir = dirname(fileURLToPath(import.meta.url))

/** Runtime-owned adapter payload for task/team child process selection. */
export const childRuntimeFeature = Object.freeze({
  id: "child-runtime",
  patches: [processTitlePatch(PI_VERSION)],
  files: [
    {
      target: "runtime",
      version: PI_VERSION,
      path: "rubato-features/child-runtime/stock-rpc-runtime.mjs",
      sourcePath: join(featureDir, "stock-rpc-runtime.mjs"),
    },
    {
      target: "runtime",
      version: PI_VERSION,
      path: "rubato-features/child-runtime/provider-extension.mjs",
      sourcePath: join(featureDir, "provider-extension.mjs"),
    },
    {
      target: "runtime",
      version: PI_VERSION,
      path: "rubato-features/child-runtime/guard-extension.mjs",
      sourcePath: join(featureDir, "guard-extension.mjs"),
    },
    {
      target: "runtime",
      version: PI_VERSION,
      path: "rubato-features/child-runtime/role-prompt-extension.mjs",
      sourcePath: join(featureDir, "role-prompt-extension.mjs"),
    },
    {
      target: "runtime",
      version: PI_VERSION,
      path: "rubato-features/child-runtime/child-rpc-entry.mjs",
      sourcePath: join(featureDir, "child-rpc-entry.mjs"),
    },
    {
      target: "runtime",
      version: PI_VERSION,
      path: "rubato-features/child-runtime/process-title.mjs",
      sourcePath: join(featureDir, "process-title.mjs"),
    },
  ],
})

export default childRuntimeFeature
