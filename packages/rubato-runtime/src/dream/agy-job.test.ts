import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { resolveAgyDreamTarget } from "./agy-job"

test("a dream configured with a removed AGY account does not use the primary account", () => {
  const home = mkdtempSync(path.join(tmpdir(), "rubato-agy-dream-"))
  try {
    const binaryPath = path.join(home, "agy")
    const main = {
      enabled: true,
      driver: "antigravity",
      displayName: "Main",
      config: { binaryPath },
      environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }],
    }
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ providerInstances: { primary: main } }))
    const env = { HOME: home, RUBATO_T3_STATE_DIR: home }

    assert.throws(() => resolveAgyDreamTarget("agy/removed-work/gemini-4-neon", env), /removed-work/)
    for (const model of ["agy/gemini-4-neon", "agy/main/gemini-4-neon", "agy/default/gemini-4-neon", "agy/primary/gemini-4-neon"]) {
      assert.equal(resolveAgyDreamTarget(model, env).binaryPath, binaryPath)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
