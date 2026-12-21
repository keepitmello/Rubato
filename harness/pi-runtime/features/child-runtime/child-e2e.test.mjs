import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { buildRubatoComponents } from "../../build-rubato.mjs"
import { stagePiRuntime } from "../../stage-runtime.mjs"
import { loadPiFeatures } from "../../feature-catalog.mjs"
import { CANDIDATE_FEATURE_NAMES } from "../rubato-components/candidate-main.mjs"

const run = promisify(execFile)
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

test("staged stock child fixture consumes the in-process and RPC runner seams", { timeout: 90_000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rubato-child-e2e-test-"))
  try {
    const build = await buildRubatoComponents({
      outputRoot: join(scratch, "build"),
      fixtureEntries: { "fixtures/child-e2e.mjs": "harness/pi-runtime/features/child-runtime/fixture.ts" },
    })
    const staged = await stagePiRuntime({
      sourceRoot,
      outputRoot: join(scratch, "stage"),
      // Every RPC child boots child-rpc-entry, which loads bootstrap.mjs and every candidate feature with it.
      features: [...await loadPiFeatures(CANDIDATE_FEATURE_NAMES), build.feature],
    })
    const env = {
      HOME: join(scratch, "home"),
      TMPDIR: scratch,
      PATH: process.env.PATH,
      PI_OFFLINE: "1",
      NO_COLOR: "1",
    }
    const result = await run(process.execPath, [join(staged.root, "rubato-features/rubato-components/fixtures/child-e2e.mjs")], {
      cwd: scratch,
      env,
      timeout: 80_000,
      maxBuffer: 512 * 1024,
    })
    const receipt = JSON.parse(result.stdout.trim())
    assert.equal(receipt.ok, true)
    assert.match(receipt.rpcEntry, /node_modules[\\/]@earendil-works[\\/]pi-coding-agent[\\/]dist[\\/]rpc-entry\.js$/)
    assert.equal(receipt.inProcess.notesInit, true)
    assert.equal(receipt.inProcess.loopGuardBlocked, true)
    assert.match(receipt.inProcess.loopGuardReason, /Loop guard blocked|blocked repeated call/)
    assert.match(receipt.inProcess.bashCwd, /in-process-cwd/)
    assert.equal(receipt.inProcess.bashParentProbeExists, false)
    assert.equal(receipt.inProcess.parentProbeExists, false)
    assert.match(receipt.inProcess.childProbe, /in-process-cwd[\\/]cwd-probe\.txt$/)
    assert.equal(receipt.rpc.notesInit, true)
    assert.equal(receipt.rpc.loopGuardBlocked, true)
    assert.match(receipt.rpc.loopGuardReason, /Loop guard blocked|blocked repeated call|loop-guard:notice/)
    assert.match(receipt.rpc.bashCwd, /rpc-cwd/)
    assert.equal(receipt.rpc.bashParentProbeExists, false)
    assert.equal(receipt.rpc.parentProbeExists, false)
    assert.match(receipt.rpc.childProbe, /rpc-cwd[\\/]cwd-probe\.txt$/)
    assert.equal(receipt.rpc.rpcExtensions.includes("provider-extension.mjs"), true)
    assert.equal(receipt.rpc.rpcExtensions.includes("extension.mjs"), true)
    assert.equal(receipt.rpc.rpcExtensions.includes("guard-extension.mjs"), true)
    assert.equal(receipt.member.entry, "child-rpc-entry.mjs")
    assert.equal(receipt.member.tools.includes("Agent"), true)
    assert.equal(receipt.member.grandchildRan, true)
    assert.deepEqual(receipt.member.subagentCosts, [0.125])
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
