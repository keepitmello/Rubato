import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import type { ChildLaunch } from "./runner"

const here = dirname(fileURLToPath(import.meta.url))
/** The Rubato checkout this code runs from. */
export const repoRoot = join(here, "..", "..", "..", "..")

/** How a memory child (a dream, a request about the user's memory) starts the engine in print mode. */
export async function resolveLaunch(env: NodeJS.ProcessEnv): Promise<ChildLaunch> {
  const enginePaths = await import(pathToFileURL(join(repoRoot, "harness", "rubato-pi", "src", "engine-paths.mjs")).href)
  const childRuntime = await import(pathToFileURL(join(repoRoot, "harness", "pi-runtime", "features", "child-runtime", "stock-rpc-runtime.mjs")).href)
  const selectNode = await import(pathToFileURL(join(repoRoot, "harness", "rubato-pi", "src", "select-node.mjs")).href)
  const root: string = enginePaths.resolvePiEngineDir(env)
  const execPath: string = await selectNode.resolveStandaloneNodeForChild(env)
  return childRuntime.resolvePiMemoryChildLaunch({ root, execPath }) as ChildLaunch
}
