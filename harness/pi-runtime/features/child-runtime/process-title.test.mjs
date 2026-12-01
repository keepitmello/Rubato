import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { stagePiRuntime } from "../../stage-runtime.mjs"
import { runtimeFactoriesFeature } from "../runtime-factories/feature.mjs"
import { childRuntimeFeature } from "./feature.mjs"
import { isElectronNode } from "./process-title.mjs"

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

// Loaded with --import: optionally poses as Electron's node mode and records every title write.
const PRELOAD = `
import { writeFileSync } from "node:fs"
if (process.env.FAKE_ELECTRON) Object.defineProperty(process.versions, "electron", { value: "1.0.0" })
const titles = []
Object.defineProperty(process, "title", { configurable: true, get: () => "node", set: (value) => { titles.push(value) } })
process.on("exit", () => writeFileSync(process.env.TITLE_LOG, JSON.stringify(titles)))
`

async function titlesSetBy(scratch, args, electron) {
  const log = join(scratch, `titles-${electron ? "electron" : "node"}-${Date.now()}.json`)
  const child = spawn(process.execPath, ["--import", join(scratch, "preload.mjs"), ...args], {
    cwd: scratch,
    env: { ...process.env, TITLE_LOG: log, FAKE_ELECTRON: electron ? "1" : "", PI_OFFLINE: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  })
  let stderr = ""
  child.stderr.on("data", (chunk) => { stderr += chunk })
  await once(child, "exit")
  try {
    return JSON.parse(await readFile(log, "utf8"))
  } catch (error) {
    throw new Error(`${args.join(" ")} left no title log: ${stderr.slice(-2000)}`, { cause: error })
  }
}

test("isElectronNode reads the Electron version", () => {
  assert.equal(isElectronNode({ versions: { node: "24.0.0", electron: "39.0.0" } }), true)
  assert.equal(isElectronNode({ versions: { node: "24.0.0" } }), false)
})

test("task children and the stock CLI keep their title under Electron's node mode", { timeout: 120_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "rubato-process-title-"))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const staged = await stagePiRuntime({
    sourceRoot,
    outputRoot: join(scratch, "stage"),
    features: [runtimeFactoriesFeature, childRuntimeFeature],
  })
  await writeFile(join(scratch, "preload.mjs"), PRELOAD)
  const entries = {
    "child-rpc-entry": join(staged.root, "rubato-features/child-runtime/child-rpc-entry.mjs"),
    cli: join(staged.root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
  }
  for (const [name, entry] of Object.entries(entries)) {
    assert.deepEqual(await titlesSetBy(scratch, [entry, "--version"], true), [], `${name} renamed itself under Electron`)
    assert.equal((await titlesSetBy(scratch, [entry, "--version"], false)).length, 1, `${name} under plain Node`)
  }
})
