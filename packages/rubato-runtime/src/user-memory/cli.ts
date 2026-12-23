#!/usr/bin/env bun
// rubato memory — the shared memory about the user, for Settings > Memory.
//
//   rubato memory view --json        what is remembered: topics, lines, evidence, requests, dream state
//   rubato memory ask <id> --json    handle the request in runtime/asks/<id>/request.json (a model answers
//                                    and changes the memory); the outcome goes to result.json and stdout
//   rubato memory reforget <id> --json  record the forgets of a landed request whose ledger write failed

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { RubatoMemorySettingsSchema } from "@rubato/config-core"
import { buildIdentityPaths, recordStoreRoot, resolveMemoryRoot } from "@rubato/memory-core"

import { requestSharedMemory, shareRoute } from "../../../../harness/msearch/src/authority.mjs"
import { loadSenpiRubatoConfig } from "../components/config-resolution"
import { childEnv } from "../dream/child-env"
import { dreamLadder } from "../dream/ladder"
import { resolveLaunch } from "../dream/launch"
import { liveMemoryVerdict } from "../dream/live-guard"
import { ASK_ID, recordForgetsAgain, runUserAsk } from "./ask"
import { composeUserView } from "./view"
import { confirmedRuleLines, setRuleChoice } from "./rule-choices"
import { exitAfterFlush } from "../exit-after-flush"

const here = dirname(fileURLToPath(import.meta.url))

async function main(argv: readonly string[]): Promise<number> {
  const env = process.env
  const [command, id] = argv.filter((arg) => !arg.startsWith("--"))
  const memoryRoot = resolveMemoryRoot(env, homedir())
  const route = shareRoute(memoryRoot, homedir())
  if (command === "authority") {
    const verdict = liveMemoryVerdict({ env, home: homedir(), cliPath: join(here, "..", "dream", "cli.ts") })
    if (!verdict.allowed || route?.mode !== "host") throw new Error("This device is not the memory host.")
    // Private input pipe, never argv (a query or record would show up in ps).
    const { store, operation } = JSON.parse(readFileSync(0, "utf8"))
    if (store !== null && !route.projects.some(project => project.store === store)) throw new Error("Unknown shared project.")
    const value = operation.op === "page-edit"
      ? await (await import("./shared-edit")).editSharedRecord(memoryRoot, store, operation)
      : operation.op.startsWith("dream-")
        ? await (await import("../dream/authority")).runAuthorityDream(memoryRoot, store, operation)
        : await (await import("./authority")).runAuthorityOperation(memoryRoot, store, operation)
    // A remote agent may be the first writer. Remember the *host's* folder
    // just as a local agent would; revoking and rejoining must not fork it.
    if (store && ["memory", "patch", "dream-land", "dream-context"].includes(operation.op)) {
      for (const project of route.projects) {
        if (project.store === store)
          recordStoreRoot({ paths: buildIdentityPaths(memoryRoot, store), root: project.cwd, home: false })
      }
    }
    process.stdout.write(`${JSON.stringify(value)}\n`)
    return 0
  }
  if (route?.mode === "client") {
    if (command === "view") {
      const view = await requestSharedMemory(memoryRoot, homedir(), { op: "user-view" })
      process.stdout.write(`${JSON.stringify(view)}\n`)
      return 0
    }
    // A client's former local rules must not survive a correction or forget.
    // Only the host chooses which records are resident on the host.
    if (command === "rule-block") return 0
    throw new Error("Manage shared user memory in Settings > Memory or on the memory host.")
  }
  if (command === "promote") {
    const verdict = liveMemoryVerdict({ env, home: homedir(), cliPath: join(here, "..", "dream", "cli.ts") })
    if (!verdict.allowed || (argv.includes("--host") && route?.mode !== "host")) throw new Error("Memory is unavailable.")
    const { promote } = await import("./promote")
    process.stdout.write(`${JSON.stringify(await promote(memoryRoot, JSON.parse(readFileSync(0, "utf8"))))}\n`)
    return 0
  }
  if (command === "rule-block") {
    const lines = await confirmedRuleLines(memoryRoot)
    if (lines.length) process.stdout.write(`<confirmed_user_rules>\n${lines.map((line) => `- ${line}`).join("\n")}\n</confirmed_user_rules>`)
    return 0
  }
  if (command === "rule") {
    const [, action, path, blob] = argv
    if ((action !== "load" && action !== "remove") || !path || !blob) throw new Error("usage: rubato memory rule load|remove PATH BLOB")
    const verdict = liveMemoryVerdict({ env, home: homedir(), cliPath: join(here, "..", "dream", "cli.ts") })
    if (!verdict.allowed) throw new Error(`${verdict.reason}; nothing ran`)
    await setRuleChoice(memoryRoot, path, blob, action === "load")
    process.stdout.write('{"saved":true}\n')
    return 0
  }
  if (command === "view") {
    // Read by the settings server, not by a person: compact JSON is 40% smaller.
    process.stdout.write(`${JSON.stringify(await composeUserView(memoryRoot))}\n`)
    return 0
  }
  if (command === "reforget") {
    if (id === undefined || !ASK_ID.test(id)) {
      process.stderr.write("rubato memory: reforget needs a request id\n")
      return 2
    }
    const verdict = liveMemoryVerdict({ env, home: homedir(), cliPath: join(here, "..", "dream", "cli.ts") })
    if (!verdict.allowed) {
      process.stderr.write(`rubato memory: ${verdict.reason}; nothing ran\n`)
      return 2
    }
    process.stdout.write(`${JSON.stringify(await recordForgetsAgain(memoryRoot, id), null, 2)}\n`)
    return 0
  }
  if (command === "ask") {
    if (id === undefined || !ASK_ID.test(id)) {
      process.stderr.write("rubato memory: ask needs a request id\n")
      return 2
    }
    // The same rule as the dream: only the installed Rubato on the default profile writes the default root.
    const verdict = liveMemoryVerdict({ env, home: homedir(), cliPath: join(here, "..", "dream", "cli.ts") })
    if (!verdict.allowed) {
      process.stderr.write(`rubato memory: ${verdict.reason}; nothing ran\n`)
      return 2
    }
    const memory = loadSenpiRubatoConfig({ cwd: homedir(), env }).config.memory ?? RubatoMemorySettingsSchema.parse({})
    let cachedLaunch: Promise<Awaited<ReturnType<typeof resolveLaunch>>> | undefined
    const result = await runUserAsk({
      memoryRoot,
      id,
      ladder: dreamLadder(memory.dream.models),
      launch: () => (cachedLaunch ??= resolveLaunch(env)),
      systemPrompt: readFileSync(join(here, "user-ask-persona.md"), "utf8"),
      env: childEnv(env),
    })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return result.status === "done" ? 0 : 1
  }
  process.stderr.write("usage: rubato memory view --json | rubato memory ask <id> --json | rubato memory reforget <id> --json\n")
  return 2
}

main(process.argv.slice(2)).then(
  (code) => exitAfterFlush(code),
  (error: unknown) => {
    process.stderr.write(`rubato memory: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    exitAfterFlush(1)
  },
)
