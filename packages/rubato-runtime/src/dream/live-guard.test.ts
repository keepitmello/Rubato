import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installedRoot, liveMemoryVerdict } from "./live-guard"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), "rb-live-guard-"))
  roots.push(root)
  const home = join(root, "home")
  const checkout = join(root, "Rubato")
  mkdirSync(join(home, ".local", "bin"), { recursive: true })
  mkdirSync(join(checkout, "packages", "rubato-runtime", "src", "dream"), { recursive: true })
  return { home, checkout, cliPath: join(checkout, "packages", "rubato-runtime", "src", "dream", "cli.ts") }
}

describe("installedRoot", () => {
  test("#given the POSIX wrapper #then it is the checkout that wrapper runs", () => {
    const { home, checkout } = setup()
    writeFileSync(join(home, ".local", "bin", "rubato"), `#!/bin/sh\nexec /bin/sh "${checkout}/harness/scripts/rubato-pi.sh" "$@"\n`)
    expect(installedRoot(home)).toBe(realpathSync(checkout))
  })

  test("#given only the Windows rubato.cmd #then it is the checkout that trampoline runs", () => {
    const { home, checkout } = setup()
    // The trampoline names the script with Windows separators (cygpath -w).
    writeFileSync(join(home, ".local", "bin", "rubato.cmd"),
      `@echo off\r\nsetlocal\r\nset "PATH=C:\\Program Files\\Git\\usr\\bin;%PATH%"\r\n"C:\\Program Files\\Git\\usr\\bin\\bash.exe" "${checkout}\\harness\\scripts\\rubato-pi.sh" %*\r\n`)
    expect(installedRoot(home)).toBe(realpathSync(checkout))
  })

  test("#given no wrapper #then there is no installed Rubato and the default memory is refused", () => {
    const { home, cliPath } = setup()
    expect(installedRoot(home)).toBeUndefined()
    const verdict = liveMemoryVerdict({ env: {}, home, cliPath })
    expect(verdict.allowed).toBe(false)
  })

  test("#given rubato.cmd runs this checkout #then that checkout may dream on the default memory", () => {
    const { home, checkout, cliPath } = setup()
    writeFileSync(join(home, ".local", "bin", "rubato.cmd"), `"bash.exe" "${checkout}/harness/scripts/rubato-pi.sh" %*\r\n`)
    expect(liveMemoryVerdict({ env: {}, home, cliPath })).toEqual({ allowed: true })
  })
})
