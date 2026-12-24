import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { agySelectionCases } from "../../../../model-core/src/__fixtures__/agy-accounts"
import { AgyAccountConfigurationError } from "@rubato/model-core"
import { AGY_AGENT_MODELS, findLocalAgySync, agyModelSlug, resolveMainAgyProfileArgs } from "./agy-models"
// @ts-expect-error Plain JS engine adapter; this test checks cross-caller account parity.
import { listConfiguredAgyAccounts, resolveCompanionAgy } from "../../../../../harness/pi-server/src/companion-agy.mjs"
// @ts-expect-error Plain JS research adapter uses the staged shared module.
import { resolveMainAgyProfile, findLocalAgySync as researchLookup } from "../../../../../harness/pi-runtime/features/media-tools/src/research/worker-models.mjs"

const dirs: string[] = []
function fixture(raw?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "agy-account-parity-"))
  dirs.push(dir)
  if (raw !== undefined) writeFileSync(path.join(dir, "settings.json"), raw)
  return { dir, env: { HOME: dir, RUBATO_T3_STATE_DIR: dir } }
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

for (const { name, settings, expected } of agySelectionCases) {
  test(`catalog, child, research and execution agree: ${name}`, async () => {
    const { dir, env } = fixture(JSON.stringify(settings))
    const accounts = await listConfiguredAgyAccounts(env)
    const model = agyModelSlug(AGY_AGENT_MODELS[0])
    if (!expected) {
      expect(accounts.find((account: { primary: boolean }) => account.primary)).toBeUndefined()
      for (const account of accounts) {
        expect(account.primary).toBe(false)
        expect(account.alias).not.toBe("main")
        expect(typeof account.label).toBe("string")
        expect(account.label.length).toBeGreaterThan(0)
        expect(await resolveCompanionAgy({ alias: account.alias, model }, env)).toMatchObject({
          profile: account.profile,
          isolated: true,
        })
      }
      expect(() => resolveMainAgyProfileArgs(env, dir)).toThrow(AgyAccountConfigurationError)
      expect(resolveMainAgyProfile(env, dir)).toMatchObject({ ready: false, args: [] })
      for (const alias of ["main", "default"]) {
        await expect(resolveCompanionAgy({ alias, model }, env)).rejects.toThrow("eligible")
      }
      return
    }
    const primary = accounts.find((account: { primary: boolean }) => account.primary)
    expect(primary.instanceId).toBe(expected)
    expect(primary.alias).toBe("main")
    const isolated = settings.providerInstances![expected]!.environment?.some(
      (entry) => entry.name === "RUBATO_LOCAL_AGY_ISOLATED" && entry.value === "1",
    )
    const profile = isolated
      ? path.join(dir, "providers", "antigravity", createHash("sha256").update(expected).digest("hex"))
      : path.join(dir, ".gemini")
    const args = isolated ? ["--gemini-dir", profile, "--app-data-dir", "antigravity-acp"] : []
    expect(primary.profile).toBe(profile)
    expect(resolveMainAgyProfileArgs(env, dir)).toEqual(args)
    expect(resolveMainAgyProfile(env, dir)).toEqual({ ready: true, args })
    for (const alias of ["main", "default"]) {
      expect(await resolveCompanionAgy({ alias, model }, env)).toMatchObject({ profile, isolated: !!isolated })
    }
  })
}

test("missing settings preserve ambient CLI support", () => {
  const { dir, env } = fixture()
  expect(resolveMainAgyProfileArgs(env, dir)).toEqual([])
  expect(resolveMainAgyProfile(env, dir)).toEqual({ ready: true, args: [] })
})

test("malformed settings fail without echoing their contents", () => {
  const { dir, env } = fixture("{ secret-token")
  expect(() => resolveMainAgyProfileArgs(env, dir)).toThrow("invalid JSON")
  const result = resolveMainAgyProfile(env, dir)
  expect(result.ready).toBe(false)
  expect(result.reason).not.toContain("secret-token")
})

test("Windows AGY hits and misses expire and both callers observe PATH changes", async () => {
  const { dir } = fixture()
  const binary = path.join(dir, "agy.exe")
  const env = { Path: `${dir};${dir}` }
  const now = Date.now
  let clock = now()
  Date.now = () => clock
  try {
    expect(findLocalAgySync(env, "win32")).toBeUndefined()
    writeFileSync(binary, "")
    expect(researchLookup(env, "win32")).toBeUndefined()
    clock += 10_000
    expect(findLocalAgySync(env, "win32")).toBe(binary)
    rmSync(binary)
    clock += 59_999
    expect(researchLookup(env, "win32")).toBe(binary)
    clock++
    expect(findLocalAgySync(env, "win32")).toBeUndefined()
    writeFileSync(binary, "")
    expect(findLocalAgySync({ Path: dir }, "win32")).toBe(binary)
  } finally { Date.now = now }
})
