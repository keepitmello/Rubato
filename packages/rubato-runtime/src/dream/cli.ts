#!/usr/bin/env bun
// rubato dream — the daily memory maintenance run, one store at a time.
//
//   rubato dream              show every store: dream on/off, last run, new sessions
//   rubato dream --due        run each enabled store whose last dream is old enough and has new sessions
//   rubato dream <store>...   run those stores now, even with no new sessions
//   --revert <store> <runId>  take a landed dream back out with one revert commit
//   --migrate <store>         run the one-time English migration for that store now (it otherwise runs
//                             on the store's next dream, once)
//   --json                    machine-readable output (the GUI reads this)
//   --trial [--base REV] [--since ISO] <store>
//                             run without merging: result stays on a branch, the clock does not move
//   --cleanup <store> [--model <provider/id>[:<thinking>]] [--only <path,…>]
//                             rewrite the store's records that break the writing standard, one record
//                             per model call (Claude Haiku 5.5 unless --model), on a branch, with
//                             before/after pairs to read; the store does not change
//   --cleanup <store> --land <runId> [--keep <path,…>]
//                             merge that reviewed run as one revertible commit; each rewrite's meaning is
//                             checked against the original first, and one that fails (or is named in
//                             --keep) lands as it was
//   --forget <store> [--trial] [--usage-until ISO]
//                             retire records unused for 60 days unless a model names the decision they
//                             change; unsure ones move to archive/, which search skips
//   --restore <store> <archive/path>
//                             move an archived record back
//   --engine                  run the dream as one engine session with file tools (the former way)
//                             instead of narrow model jobs with no tools (capture.ts)
//   --replay <runId>          with --trial: read the transcripts that earlier run read, from its base
//   --user                    run the user dream now: what project dreams noticed about the person goes
//                             into the shared user store (it otherwise runs after project dreams, on
//                             --due and after named runs, whenever there is something new)

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { DEFAULT_DREAM_MODELS, mergeRubatoConfigRecords, migrateUserConfigDreamModels, resolveRubatoConfigView, RubatoMemorySettingsSchema } from "@rubato/config-core"
import { buildIdentityPaths, GitMemoryRepo, readStoreRecord, resolveMemoryRoot } from "@rubato/memory-core"

import { shareRoute } from "../../../../harness/msearch/src/authority.mjs"
import type { SharedProject } from "./shared"
import { loadSenpiRubatoConfig } from "../components/config-resolution"
import { detectConnectedDreamProviders, dreamLadder, resolveDefaultDreamModels } from "./ladder"
import { matchesLegacyDreamDefaults } from "../../../model-core/src/dream-defaults.mjs"
import {
  dreamDir,
  dreamWindowOpen,
  readDreamState,
  revertDream,
  runDream,
  sessionSinceMs,
  type DreamRunRecord,
  type DreamRung,
  type DreamState,
} from "./runner"
import { agentDir, childEnv } from "./child-env"
import { liveMemoryVerdict } from "./live-guard"
import { languageMigrationDue, runLanguageMigration } from "./migrate-language"
import { DEFAULT_CLEANUP_MODEL, landCleanup, runStandardCleanup } from "./cleanup"
import { DEFAULT_JOB_MODEL } from "./job"
import { runForgetting } from "./tidy"
import { ARCHIVE_DIR } from "./gate"
import { AS_DREAM, underWriterLock } from "./runner"
import { createNodeGitExec } from "@rubato/memory-core"
import { companionOnlyStore, countStoreFiles, createStoreNameResolver, listExistingStores, sameFolder, scanStoreSessions, scheduledSessionIds, type SessionFile } from "./stores"
import { resolveLaunch } from "./launch"
import { discoverAllSessionFiles } from "./skill-evidence"
import { runSkillProposalPass } from "./skill-proposals"
import { runUserDream, userDreamDue } from "../user-memory/user-dream"
import { smokeDream } from "./onboarding-smoke"
import { exitAfterFlush } from "../exit-after-flush"

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, "..", "..", "..", "..")

interface StoreStatus {
  readonly store: string
  readonly enabled: boolean
  readonly lastDreamAt?: string
  readonly lastRunId?: string
  readonly newSessions: number
  readonly due: boolean
  /** Project roots the store is used from (store.json). */
  readonly roots: readonly string[]
  /** The home-directory store. */
  readonly home: boolean
  /** Markdown files in the store. */
  readonly files: number
  /** The one-time English migration has not run yet (or failed and may retry). */
  readonly migrationDue: boolean
}

async function main(argv: readonly string[]): Promise<number> {
  // Dispatch before config migration, store discovery and every live memory operation.
  if (argv[0] === "--onboarding-smoke") {
    const result = await smokeDream(dreamLadder(JSON.parse(argv[1] ?? "[]")), process.env)
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return 0
  }
  const json = argv.includes("--json")
  const due = argv.includes("--due")
  const trial = argv.includes("--trial")
  const base = optionValue(argv, "--base")
  const sinceIso = optionValue(argv, "--since")
  const migrateStore = optionValue(argv, "--migrate")
  const userNow = argv.includes("--user")
  if (trial && userNow) {
    process.stderr.write("rubato dream: --trial is for project stores; --user publishes changes\n")
    return 2
  }
  const cleanupStore = optionValue(argv, "--cleanup")
  const named = argv.filter((arg, index) => !arg.startsWith("--") && !["--base", "--since", "--migrate", "--cleanup", "--model", "--only", "--replay", "--forget", "--restore", "--usage-until", "--land", "--keep"].includes(argv[index - 1] ?? ""))
  const env = process.env
  const now = Date.now()
  const revertStore = optionValue(argv, "--revert")
  const authority = argv.includes("--authority")
  const writes = authority || due || named.length > 0 || revertStore !== undefined || migrateStore !== undefined || userNow || cleanupStore !== undefined || argv.includes("--forget") || argv.includes("--restore")

  // Only the installed Rubato on the default profile touches the default memory root (live-guard.ts).
  // Any other copy may still read the status; it writes nothing, the user config included.
  const verdict = liveMemoryVerdict({ env, home: homedir(), cliPath: fileURLToPath(import.meta.url) })
  if (!verdict.allowed && writes) {
    process.stderr.write(`rubato dream: ${verdict.reason}; nothing ran\n`)
    return due ? 0 : 2
  }

  // Moves the old category ladder into memory.dream.models and drops the category keys, once,
  // with a backup. Sessions start `dream --due`, so every install passes here. A failure only
  // means the old keys stay; loading already ignores them.
  if (verdict.allowed && !authority) {
    try {
      migrateUserConfigDreamModels({ env: {
        ...(env.HOME ? { HOME: env.HOME } : {}),
        ...(env.USERPROFILE ? { USERPROFILE: env.USERPROFILE } : {}),
      } })
    } catch {}
  }

  const loadedConfig = loadSenpiRubatoConfig({ cwd: homedir(), env })
  const userConfig = loadedConfig.config
  const memory = userConfig.memory ?? RubatoMemorySettingsSchema.parse({})
  const dream = memory.dream
  const disabledProviders = userConfig.providers?.disabled
  const connectedProviders = detectConnectedDreamProviders({ env, disabledProviders })
  const raw = loadedConfig.layers.reduce<Record<string, unknown>>(
    (config, layer) => mergeRubatoConfigRecords(config, layer.config), {},
  )
  const selected = resolveRubatoConfigView({
    config: raw, harness: "senpi", ...(loadedConfig.profile === undefined ? {} : { profile: loadedConfig.profile }),
  })
  const selectedDream = (selected.config as { memory?: { dream?: { models?: unknown; models_defaults_version?: unknown } } }).memory?.dream
  const explicit = selectedDream?.models
  const isLegacyOnboardingSnapshot =
    selectedDream?.models_defaults_version === undefined
    && matchesLegacyDreamDefaults(explicit)
  const hasExplicitDreamModels = Array.isArray(explicit) && explicit.length > 0 && !isLegacyOnboardingSnapshot
  const connectedDefaults = hasExplicitDreamModels
    ? []
    : resolveDefaultDreamModels({ env, connected: connectedProviders, disabledProviders })
  const disabled = new Set((disabledProviders ?? []).map((provider) => provider.trim().toLowerCase()))
  const models = hasExplicitDreamModels
    ? dreamLadder(dream.models)
    : connectedDefaults.length > 0
      ? connectedDefaults
      : dreamLadder(DEFAULT_DREAM_MODELS).filter(({ model }) => !disabled.has(model.split("/")[0]!))
  const memoryRoot = resolveMemoryRoot(env, homedir())
  const route = shareRoute(memoryRoot, homedir())
  const minGapMs = dream.min_hours_between * 60 * 60_000
  const userOptions = {
    memoryRoot, ladder: models, launch: () => resolveLaunch(env),
    systemPrompt: readFileSync(join(here, "..", "user-memory", "user-dream-persona.md"), "utf8"),
    env: childEnv(env), force: userNow, retryGapMs: minGapMs,
  }
  if (authority) {
    // A request from a trusted device may trigger the user curator, never a
    // sweep of other projects, sessions or companion skill proposals.
    if (route?.mode !== "host") throw new Error("This device is no longer the memory host.")
    const store = optionValue(argv, "--forget")
    if (store) {
      if (!route.projects.some(project => project.store === store)) throw new Error("This project is no longer shared.")
      if (dream.stores[store]?.enabled === false) return 0
      const result = await runForgetting({
        store, paths: buildIdentityPaths(memoryRoot, store), ladder: models, launch: userOptions.launch,
        env: childEnv(env), systemPrompt: readFileSync(join(here, "tidy.md"), "utf8"), archiveOnly: true,
      })
      return result.status === "failed" ? 1 : 0
    }
    return (await runUserDream(userOptions)).status === "failed" ? 1 : 0
  }

  const localStore = createStoreNameResolver((cwd) => loadSenpiRubatoConfig({ cwd, env }).config.memory?.agent, env)
  const local = new Set(listExistingStores(memoryRoot))
  const shared = new Map<string, SharedProject>()
  const names = new Map<string, string>()
  for (const project of route?.projects ?? []) {
    const old = localStore(project.cwd)
    if (old && (route?.mode === "client" || old !== project.store)) local.delete(old)
    const name = route?.mode === "client" ? `shared.${project.store}` : project.store
    names.set(project.store, name)
    if (route?.mode === "client") shared.set(name, { ...project, memoryRoot })
  }
  // A removed checkout may not resolve locally anymore. Do not let the
  // scheduled migration or an explicit maintenance run revive its old store.
  if (route?.mode === "client") {
    for (const store of local) {
      const roots = readStoreRecord(buildIdentityPaths(memoryRoot, store).root)?.roots
      if (roots?.length && roots.every(cwd => shareRoute(memoryRoot, cwd)?.project)) local.delete(store)
    }
  }
  const resolveStore = (cwd: string) => {
    const binding = route && shareRoute(memoryRoot, cwd)?.project
    return binding ? names.get(binding) : localStore(cwd)
  }
  const pathsOf = (store: string) => buildIdentityPaths(shared.has(store) ? join(memoryRoot, "shared-dream") : memoryRoot, store)

  const states = new Map<string, DreamState>()
  for (const store of new Set([...local, ...names.values()])) states.set(store, await readDreamState(pathsOf(store)))
  const maintenance = [revertStore, migrateStore, cleanupStore, optionValue(argv, "--forget"), optionValue(argv, "--restore")]
  if (maintenance.some(store => store && shared.has(store)) || ((trial || argv.includes("--engine")) && named.some(store => shared.has(store)))) {
    process.stderr.write("rubato dream: run maintenance, trials and engine dreams on the memory host\n")
    return 2
  }

  if (revertStore !== undefined) {
    const runId = argv[argv.indexOf("--revert") + 2]
    if (runId === undefined || runId.startsWith("--")) {
      process.stderr.write("rubato dream: --revert needs a store and a run id\n")
      return 2
    }
    if (!states.has(revertStore)) {
      process.stderr.write(`rubato dream: no memory store named ${revertStore}\n`)
      return 2
    }
    await revertDream(pathsOf(revertStore), revertStore, runId, env)
    process.stdout.write(json
      ? `${JSON.stringify({ store: revertStore, runId, review: "reverted" })}\n`
      : `dream: ${revertStore} ${runId} reverted\n`)
    return 0
  }
  let cachedLaunch: Promise<Awaited<ReturnType<typeof resolveLaunch>>> | undefined
  const lazyLaunch = () => (cachedLaunch ??= resolveLaunch(env))
  const forgetStore = optionValue(argv, "--forget")
  if (forgetStore !== undefined) {
    if (!states.has(forgetStore)) {
      process.stderr.write(`rubato dream: no memory store named ${forgetStore}\n`)
      return 2
    }
    const until = optionValue(argv, "--usage-until")
    const picked = optionValue(argv, "--model")
    const record = await runForgetting({
      store: forgetStore,
      paths: pathsOf(forgetStore),
      ladder: picked === undefined ? models : [{ model: picked.split(":")[0]!, ...(picked.includes(":") ? { thinking: picked.split(":")[1]! } : {}) }],
      launch: lazyLaunch,
      systemPrompt: readFileSync(join(here, "tidy.md"), "utf8"),
      env: childEnv(env),
      trial,
      ...(until === undefined ? {} : { usageUntilMs: Date.parse(until) }),
    })
    process.stdout.write(json
      ? `${JSON.stringify({ runs: [record] }, null, 2)}\n`
      : `dream: ${forgetStore} forgetting ${record.status}${record.reason === undefined ? "" : ` (${record.reason})`} ${(record.verdicts ?? []).map((v) => `\n  ${v.verdict.padEnd(7)} ${v.path} — ${v.reason}`).join("")}\n${record.usage?.totalTokens ?? 0} tokens run ${record.runId}${record.branch === undefined ? "" : ` on ${record.branch}`}\n`)
    return record.status === "failed" ? 1 : 0
  }
  const restoreStore = optionValue(argv, "--restore")
  if (restoreStore !== undefined) {
    const archived = argv[argv.indexOf("--restore") + 2]
    if (!states.has(restoreStore) || archived === undefined || !archived.startsWith(ARCHIVE_DIR)) {
      process.stderr.write("rubato dream: --restore needs a store and a path under archive/\n")
      return 2
    }
    const paths = pathsOf(restoreStore)
    const exec = createNodeGitExec()
    const original = archived.slice(ARCHIVE_DIR.length)
    const result = await underWriterLock(paths, restoreStore, "dream restore", async () => {
      const git = (argv2: readonly string[]) => exec.run(argv2, { cwd: paths.repo, timeoutMs: 60_000, env })
      const moved = await git(["mv", archived, original])
      if (moved.code !== 0) return moved.stderr.trim() || moved.stdout.trim()
      const committed = await git([...AS_DREAM, "commit", "-q", "-m", `memory: restore ${original} from the archive`])
      return committed.code === 0 ? true : committed.stderr.trim()
    })
    if (result !== true) {
      process.stderr.write(`rubato dream: restore failed: ${result}\n`)
      return 1
    }
    process.stdout.write(`dream: ${restoreStore} restored ${original}\n`)
    return 0
  }
  if (cleanupStore !== undefined) {
    if (!states.has(cleanupStore)) {
      process.stderr.write(`rubato dream: no memory store named ${cleanupStore}\n`)
      return 2
    }
    const landRun = optionValue(argv, "--land")
    if (landRun !== undefined) {
      const keep = optionValue(argv, "--keep")
      const landed = await landCleanup({
        store: cleanupStore, paths: pathsOf(cleanupStore), runId: landRun, env: childEnv(env),
        ...(keep === undefined ? {} : { keepAsIs: keep.split(",") }),
        meaning: { launch: lazyLaunch, ladder: [DEFAULT_CLEANUP_MODEL], prompt: readFileSync(join(here, "meaning-check.md"), "utf8") },
      })
      process.stdout.write(json
        ? `${JSON.stringify({ runs: [landed] }, null, 2)}\n`
        : `dream: ${cleanupStore} cleanup ${landRun} ${landed.status}${landed.reason === undefined ? "" : ` (${landed.reason})`}${landed.status === "merged" ? `; take it back out with rubato dream --revert ${cleanupStore} ${landRun}` : ""}\n`)
      return landed.status === "merged" ? 0 : 1
    }
    const picked = optionValue(argv, "--model")
    const [pickedModel, pickedThinking] = picked === undefined ? [] : picked.split(":")
    const only = optionValue(argv, "--only")
    const record = await runStandardCleanup({
      store: cleanupStore,
      paths: pathsOf(cleanupStore),
      ladder: [pickedModel === undefined ? DEFAULT_CLEANUP_MODEL : { model: pickedModel, ...(pickedThinking === undefined ? {} : { thinking: pickedThinking }) }],
      launch: lazyLaunch,
      systemPrompt: readFileSync(join(here, "standard-cleanup.md"), "utf8"),
      meaningPrompt: readFileSync(join(here, "meaning-check.md"), "utf8"),
      env: childEnv(env),
      ...(only === undefined ? {} : { only: only.split(",") }),
    })
    const review = join(pathsOf(cleanupStore).runtime, "dream", "runs", record.runId, "review")
    process.stdout.write(json
      ? `${JSON.stringify({ runs: [record] }, null, 2)}\n`
      : [
        `dream: ${cleanupStore} cleanup ${record.status}${record.reason === undefined ? "" : ` (${record.reason})`}: rewritten ${record.rewritten ?? 0}, kept ${record.kept ?? 0}, left as they were ${record.leftAsIs ?? 0}; ${record.usage?.totalTokens ?? 0} tokens; run ${record.runId}`,
        ...(record.status === "trial" ? [
          "Nothing in the store has changed. Read the before/after pairs in:",
          `  ${review}/README.md`,
          `Land exactly this run: rubato dream --cleanup ${cleanupStore} --land ${record.runId}`,
        ] : []),
        "",
      ].join("\n"))
    return record.status === "failed" ? 1 : 0
  }
  const replay = optionValue(argv, "--replay")
  if (replay !== undefined && (!trial || named.length !== 1)) {
    process.stderr.write("rubato dream: --replay needs --trial and one store\n")
    return 2
  }
  const replayRun = replay === undefined ? undefined : join(pathsOf(named[0]!).runtime, "dream", "runs", replay)
  const replayBase = replayRun === undefined ? undefined : (JSON.parse(readFileSync(join(replayRun, "run.json"), "utf8")) as { baseRevision?: string }).baseRevision
  const jobs = argv.includes("--engine")
    ? undefined
    : { prompts: { extract: readFileSync(join(here, "capture-extract.md"), "utf8"), integrate: readFileSync(join(here, "capture-integrate.md"), "utf8") } }
  const pickedModel = optionValue(argv, "--model")
  // Prepend DEFAULT_JOB_MODEL (Haiku) only when Anthropic is actually connected & enabled
  // (or explicitly placed in the ladder), so disconnected models never enter as #1.
  const defaultJobProvider = DEFAULT_JOB_MODEL.model.split("/")[0]?.toLowerCase() ?? ""
  const includeDefaultJobModel =
    connectedProviders.has(defaultJobProvider)
    || models.some((rung) => rung.model === DEFAULT_JOB_MODEL.model)
  const jobLadder = includeDefaultJobModel
    ? [DEFAULT_JOB_MODEL, ...models.filter((rung) => rung.model !== DEFAULT_JOB_MODEL.model)]
    : models
  const ladderFor = pickedModel !== undefined
    ? [{ model: pickedModel.split(":")[0]!, ...(pickedModel.includes(":") ? { thinking: pickedModel.split(":")[1]! } : {}) }]
    : jobs === undefined ? models : jobLadder
  const skillTriageModels = dreamLadder(dream.skill_triage_models ?? [])
  const skillDraftModels = dreamLadder(dream.skill_draft_models ?? [])
  const skillTriageLadder = skillTriageModels.length > 0 ? skillTriageModels : models
  const skillDraftLadder = skillDraftModels.length > 0 ? skillDraftModels : models
  const trialSinceMs = sinceIso === undefined ? undefined : Date.parse(sinceIso)
  if (trialSinceMs !== undefined && !Number.isFinite(trialSinceMs)) {
    process.stderr.write(`rubato dream: --since is not a date: ${sinceIso}\n`)
    return 2
  }
  // The companion's conversations and its store are dreamed by the companion's own dream
  // (harness/companion/dream), in its voice; this one would read them as coding sessions.
  const companions = await companionProfiles(env)
  const scheduled = scheduledSessionIds(env)
  const scan = scanStoreSessions({
    sessionsRoot: join(agentDir(env), "sessions"),
    ...(names.size ? { bridge: { root: join(agentDir(env), "agy-bridge-sessions"), stores: new Set(names.values()) } } : {}),
    sinceMs: (store, sessionId) => trialSinceMs ?? sessionSinceMs(states.get(store) ?? {}, sessionId, now),
    resolveStore,
    skipFolder: (cwd) => companions.some(profile => sameFolder(cwd, profile.home)),
    skipSession: (id) => scheduled.has(id),
  })
  const companionStores = new Set(companions.flatMap(profile => {
    const resolved = companionOnlyStore({ companionFolder: profile.home, resolveStore, folders: scan.folders })
    return [...(resolved ? [resolved] : []), ...(profile.id !== "segno" ? [profile.memoryAgent] : [])]
  }))
  for (const companionStore of companionStores) {
    if ([...named, migrateStore].includes(companionStore)) {
      process.stderr.write(`rubato dream: ${companionStore} is the companion's memory; the companion dreams it itself\n`)
      return 2
    }
    states.delete(companionStore)
  }
  const sessionsByStore = scan.sessions
  const statuses: StoreStatus[] = []
  const migrationDue = new Map<string, boolean>()
  for (const store of local) if (states.has(store)) migrationDue.set(store, await languageMigrationDue(pathsOf(store), now, minGapMs))
  for (const [store, state] of states) {
    const record = readStoreRecord(pathsOf(store).root)
    const enabled = dream.stores[store]?.enabled !== false
    const newSessions = sessionsByStore.get(store)?.length ?? 0
    statuses.push({
      store,
      enabled,
      ...(state.last_dream_at === undefined ? {} : { lastDreamAt: state.last_dream_at }),
      ...(state.lastRunId === undefined ? {} : { lastRunId: state.lastRunId }),
      newSessions,
      due: enabled && newSessions > 0 && dreamWindowOpen(state, now, minGapMs),
      roots: record?.roots ?? route?.projects.filter(p => names.get(p.store) === store).map(p => p.cwd) ?? [],
      home: record?.home === true,
      files: countStoreFiles(pathsOf(store).repo),
      migrationDue: migrationDue.get(store) === true,
    })
  }

  if (!due && named.length === 0 && migrateStore === undefined && !userNow) {
    if (json) {
      process.stdout.write(`${JSON.stringify({
        models,
        ...(skillTriageModels.length > 0 ? { skillTriageModels } : {}),
        ...(skillDraftModels.length > 0 ? { skillDraftModels } : {}),
        stores: statuses,
      }, null, 2)}\n`)
    }
    else printStatuses(statuses, jobLadder)
    return 0
  }

  const targets = migrateStore !== undefined ? [] : due ? statuses.filter((status) => status.due).map((status) => status.store) : named
  // The English migration runs once per store, before that store's next dream: every enabled store on
  // `--due` (new sessions or not, so a quiet store migrates too), each named store, or `--migrate`.
  const migrations = migrateStore !== undefined
    ? [migrateStore]
    : trial
      ? []
      : due
        ? statuses.filter((status) => status.enabled && status.migrationDue).map((status) => status.store)
        : named.filter((store) => migrationDue.get(store) === true)
  const unknown = [...targets, ...migrations].filter((store) => !states.has(store))
  if (unknown.length > 0) {
    process.stderr.write(`rubato dream: no memory store named ${unknown.join(", ")}\n`)
    return 2
  }
  // The user dream follows project dreams (they are what notice things about the person), on --due and
  // after named runs, whenever something waits; `--user` runs it now. Never on trials or migrations.
  const userDream = userNow ? "now" : !trial && migrateStore === undefined && (due || named.length > 0) ? "if-due" : "no"
  // A client has no local user curator. Check with the host *after* running
  // projects, so losing the link never stops an unrelated local project.
  const userWaiting = userDream === "if-due" && (route?.mode === "client" || await userDreamDue(memoryRoot, now, minGapMs))
  // Nothing due is the common answer to the session-start/end ask: finish before touching the engine.
  if (targets.length === 0 && migrations.length === 0 && userDream !== "now" && !userWaiting) {
    if (json) process.stdout.write(`${JSON.stringify({ runs: [] }, null, 2)}\n`)
    return 0
  }
  const launch = lazyLaunch
  const systemPrompt = [
    readFileSync(join(here, "dream-persona.md"), "utf8"),
    readFileSync(join(repoRoot, "harness", "skills", "memory-discipline", "SKILL.md"), "utf8"),
  ].join("\n\n")

  const records: DreamRunRecord[] = []
  for (const store of migrations) {
    if (!json) process.stderr.write(`dream: ${store} English migration …\n`)
    const record = await runLanguageMigration({
      store,
      paths: pathsOf(store),
      ladder: models,
      launch,
      systemPrompt: readFileSync(join(here, "language-migration.md"), "utf8"),
      env: childEnv(env),
      force: migrateStore !== undefined,
    })
    records.push(record)
    if (!json) process.stderr.write(`dream: ${store} English migration ${record.status}${record.reason === undefined ? "" : ` (${record.reason})`} ${record.commits.length} commit(s)${record.runId === "" ? "" : ` run ${record.runId}`}\n`)
  }
  for (const store of targets) {
    if (!json) process.stderr.write(`dream: ${store} …\n`)
    if (route?.mode === "host" && !local.has(store)) {
      const paths = pathsOf(store)
      await underWriterLock(paths, store, "initialize linked project", () => new GitMemoryRepo({ dir: paths.repo, agentId: store }).init())
    }
    const record = await runDream({
      store,
      paths: pathsOf(store),
      shared: shared.get(store),
      sessions: sessionsByStore.get(store) ?? ([] as SessionFile[]),
      ladder: ladderFor,
      launch,
      systemPrompt,
      env: childEnv(env),
      projectFolders: [...(scan.folders.get(store) ?? [])],
      force: !due,
      minGapMs,
      ...(jobs === undefined ? {} : { jobs }),
      ...(trial ? { trial: {
        ...((base ?? replayBase) === undefined ? {} : { baseRevision: (base ?? replayBase)! }),
        ...(trialSinceMs === undefined ? {} : { sinceMs: trialSinceMs }),
        ...(replayRun === undefined ? {} : { replayDir: join(replayRun, "transcripts") }),
      } } : {}),
    })
    records.push(record)
    // Forgetting follows each store's dream once a day: records unused for 60 days go to the archive
    // unless a model names the decision they change. Never on trials.
    if (!shared.has(store) && !trial && (record.status === "merged" || record.status === "noop") && record.runId !== "") {
      const forgot = await runForgetting({
        store, paths: pathsOf(store), ladder: ladderFor, launch, systemPrompt: readFileSync(join(here, "tidy.md"), "utf8"),
        env: childEnv(env), archiveOnly: true,
      })
      records.push(forgot)
      if (!json) process.stderr.write(`dream: ${store} forgetting ${forgot.status}${forgot.reason === undefined ? "" : ` (${forgot.reason})`}${(forgot.verdicts ?? []).filter((v) => v.verdict !== "keep").map((v) => ` ${v.verdict} ${v.path}`).join("")}\n`)
    }
    // Verified skill proposal pass (Option A): runs only when verified sessions exist (hard filter).
    // Never touches live skills; stages pending proposals after harness-engineering drafting + gate.
    if (!trial && (record.status === "merged" || record.status === "noop") && record.runId !== "" && env.RUBATO_DISABLE_SKILL_PROPOSALS !== "1") {
      try {
        const storeState = states.get(store) ?? {}
        const sinceOf = (id: string) => sessionSinceMs(storeState, id, now)
        const storeSessionPaths = new Set((sessionsByStore.get(store) ?? []).map((s) => s.path))
        // Include AGY bridge sessions mapped to the same store so all thread routes are covered.
        const agyBridgeRoot = join(agentDir(env), "agy-bridge-sessions")
        for (const extra of discoverAllSessionFiles({ sessionsRoots: [agyBridgeRoot], sinceMs: sinceOf })) {
          if (resolveStore(extra.cwd) === store) storeSessionPaths.add(extra.path)
        }
        const skillResult = await runSkillProposalPass({
          store,
          memoryRoot,
          sessionPaths: [...storeSessionPaths],
          sinceMs: sinceOf,
          launch,
          draftLadder: skillDraftLadder.length > 0 ? skillDraftLadder : ladderFor,
          triageLadder: skillTriageLadder.length > 0 ? skillTriageLadder : ladderFor,
          runDir: join(dreamDir(pathsOf(store)), "runs", record.runId, "skill-proposals"),
          runId: record.runId,
          env: childEnv(env),
          repoRoot,
        })
        if (!json && (skillResult.created.length > 0 || skillResult.rejectedByGate.length > 0)) {
          process.stderr.write(`dream: ${store} skill-proposals staged=${skillResult.created.length} (structural=${skillResult.structural}) gated=${skillResult.rejectedByGate.length}\n`)
        }
      } catch (err) {
        if (!json) process.stderr.write(`dream: ${store} skill-proposals error: ${err instanceof Error ? err.message : String(err)}\n`)
      }
    }
    if (!json) process.stderr.write(`dream: ${store} ${record.status}${record.reason === undefined ? "" : ` (${record.reason})`} ${record.commits.length} commit(s)${record.branch === undefined ? "" : ` on ${record.branch}`}${record.usage === undefined ? "" : ` ${record.usage.totalTokens} tokens`} run ${record.runId}\n`)
  }
  if (userDream === "now" || (userDream === "if-due" && (userWaiting || await userDreamDue(memoryRoot, now, minGapMs)))) {
    if (!json) process.stderr.write("dream: user memory …\n")
    if (shareRoute(memoryRoot, homedir())?.mode !== route?.mode) throw new Error("Memory sharing changed; run the dream again.")
    const record = await runUserDream({ ...userOptions, launch })
    if (record.runId !== "" || userDream === "now" || record.status !== "noop") records.push(record)
    if (!json) process.stderr.write(`dream: user memory ${record.status}${record.reason === undefined ? "" : ` (${record.reason})`} ${record.commits.length} commit(s)\n`)
    // Also scan companion (Segno) sessions — both native and AGY — so all 4 thread combinations feed skill proposals.
    if (!trial && record.status !== "failed" && (route?.mode !== "client" || record.status === "queued") && env.RUBATO_DISABLE_SKILL_PROPOSALS !== "1") {
      try {
        const lookbackMs = now - 7 * 24 * 60 * 60_000
        const companionRoots = [join(agentDir(env), "sessions"), join(agentDir(env), "agy-bridge-sessions")]
        const companionPaths = discoverAllSessionFiles({
          sessionsRoots: companionRoots,
          sinceMs: () => lookbackMs,
        })
          .filter((item) => companions.some((profile) => sameFolder(item.cwd, profile.home)))
          .map((item) => item.path)
        if (companionPaths.length > 0) {
          const skillResult = await runSkillProposalPass({
            store: "companion",
            memoryRoot,
            sessionPaths: companionPaths,
            sinceMs: () => lookbackMs,
            launch,
            draftLadder: skillDraftLadder.length > 0 ? skillDraftLadder : ladderFor,
            triageLadder: skillTriageLadder.length > 0 ? skillTriageLadder : ladderFor,
            runDir: join(memoryRoot, "skill-proposals", "runs", record.runId || `companion-${now}`),
            runId: record.runId || undefined,
            env: childEnv(env),
            repoRoot,
          })
          if (!json && skillResult.created.length > 0) {
            process.stderr.write(`dream: companion skill-proposals staged=${skillResult.created.length}\n`)
          }
        }
      } catch (err) {
        if (!json) process.stderr.write(`dream: companion skill-proposals error: ${err instanceof Error ? err.message : String(err)}\n`)
      }
    }
  }
  if (json) process.stdout.write(`${JSON.stringify({ runs: records }, null, 2)}\n`)
  return records.some((record) => record.status === "failed") ? 1 : 0
}

function optionValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}

function printStatuses(all: readonly StoreStatus[], models: readonly DreamRung[]): void {
  let statuses = all
  const ladder = models.map((rung) => rung.thinking === undefined ? rung.model : `${rung.model} (${rung.thinking})`)
  process.stdout.write(`dream models: ${ladder.length === 0 ? "none" : ladder.join(" → ")}\n\n`)
  // Stores with nothing to show would bury the ones in use under test leftovers.
  statuses = statuses.filter((status) => status.enabled || status.lastDreamAt !== undefined)
  for (const status of statuses) {
    const last = status.lastDreamAt === undefined ? "never" : status.lastDreamAt
    const flag = status.enabled ? "on " : "off"
    process.stdout.write(`${flag}  ${status.store.padEnd(28)} last ${last}  new sessions ${status.newSessions}${status.due ? "  due" : ""}\n`)
  }
}

/** Registration owns identity and home; the coding dream cannot claim any companion's records. */
async function companionProfiles(env: NodeJS.ProcessEnv): Promise<Array<{ id: string; home: string; memoryAgent: string }>> {
  const registry = await import(pathToFileURL(join(repoRoot, "harness", "companion", "registry.mjs")).href)
  return registry.listCompanions(env)
}

main(process.argv.slice(2)).then(
  (code) => exitAfterFlush(code),
  (error: unknown) => {
    process.stderr.write(`rubato dream: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    exitAfterFlush(1)
  },
)
