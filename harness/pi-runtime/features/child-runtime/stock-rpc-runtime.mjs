import { existsSync } from "node:fs"
import { dirname, isAbsolute, join, sep } from "node:path"
import { pathToFileURL } from "node:url"

const STOCK_PACKAGE = "@earendil-works/pi-coding-agent"
const STOCK_RPC_ENTRY = `${STOCK_PACKAGE}/rpc-entry`

/**
 * Build the deliberately small profile shared by Rubato's child runners.
 *
 * `--no-extensions` remains the child default. Only provider-bearing extension
 * paths supplied here are forwarded with `--extension`; parent task/MCP/UI
 * assembly is never copied into the detached process. In-process callers can
 * carry the parent's canonical modelRuntime separately through the task factory
 * options, while RPC children reproduce only this explicit provider profile.
 */
export function createPiChildFeatureProfile({ rpcExtensions = [], inProcessFactories = [], agentDir } = {}) {
  if (!Array.isArray(rpcExtensions)) throw new TypeError("stock child rpcExtensions must be an array")
  const seen = new Set()
  const extensions = []
  for (const entry of rpcExtensions) {
    if (typeof entry !== "string" || entry.length === 0 || !isAbsolute(entry)) throw new TypeError("stock child extension paths must be absolute, non-empty strings")
    if (seen.has(entry)) continue
    seen.add(entry)
    extensions.push(entry)
  }
  if (!Array.isArray(inProcessFactories) || inProcessFactories.some((factory) => typeof factory !== "function")) {
    throw new TypeError("stock child in-process factories must be functions")
  }
  return Object.freeze({
    rpcExtensions: Object.freeze(extensions),
    inProcessFactories: Object.freeze([...inProcessFactories]),
    ...(agentDir === undefined ? {} : { agentDir }),
  })
}

export function serviceTierExtensionPath(root) {
  return join(root, "rubato-features", "service-tier", "extension.mjs")
}

function requestedServiceTier(value) {
  return value === "priority" || value === "auto" ? value : undefined
}

/** Resolve the staged Rubato provider-only extension closure for RPC children. */
export function resolvePiChildProviderProfile({ root, agentDir, includeContextNotes = false, includeGuards = false, includeRolePrompt = false, serviceTier } = {}) {
  if (typeof root !== "string" || root.length === 0) throw new Error("stock child provider profile requires the staged runtime root")
  const entries = [join(root, "rubato-features", "child-runtime", "provider-extension.mjs")]
  if (includeContextNotes) entries.push(join(root, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "rubato-features", "context-notes", "extension.mjs"))
  if (includeGuards) entries.push(join(root, "rubato-features", "child-runtime", "guard-extension.mjs"))
  if (includeRolePrompt) entries.push(join(root, "rubato-features", "child-runtime", "role-prompt-extension.mjs"))
  // Service-tier is not part of the default child closure. Only a requested tier loads it.
  if (requestedServiceTier(serviceTier) !== undefined) entries.push(serviceTierExtensionPath(root))
  const prerequisites = [join(root, "node_modules", "@earendil-works", "pi-ai", "dist", "rubato-features", "provider-execution", "extension.mjs")]
  if (includeContextNotes) prerequisites.push(join(root, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "rubato-features", "context-notes", "src", "extensions", "context-notes.mjs"))
  if (includeGuards) prerequisites.push(join(root, "rubato-features", "tool-guards", "index.mjs"))
  if (includeRolePrompt) {
    prerequisites.push(
      join(root, "rubato-features", "prompt-rules", "role-prompt.mjs"),
      join(root, "rubato-features", "prompt-rules", "elapsed-time.mjs"),
      join(root, "rubato-features", "prompt-rules", "handoff-return.mjs"),
      join(root, "rubato-features", "prompt-rules", "broken-env.mjs"),
    )
  }
  for (const entry of [...entries, ...prerequisites]) {
    if (!existsSync(entry)) throw new Error(`stock child provider profile entry is missing: ${entry}`)
  }
  // provider-extension.mjs imports and binds provider-execution itself; the
  // prerequisite is staged but must not be passed as a standalone factory.
  return createPiChildFeatureProfile({ rpcExtensions: entries, agentDir })
}

const CHILD_OWNED_FILE_TOOLS = new Set(["read", "write", "edit", "ls", "grep", "find", "powershell", "bash"])

function isChildNotesExtensionPath(entry) {
  return typeof entry === "string" && entry.includes(`${sep}context-notes${sep}`) && entry.endsWith(`${sep}extension.mjs`)
}

function isChildGuardExtensionPath(entry) {
  return typeof entry === "string" && entry.endsWith(`${sep}guard-extension.mjs`)
}

function isChildRolePromptExtensionPath(entry) {
  return typeof entry === "string" && entry.endsWith(`${sep}role-prompt-extension.mjs`)
}

function isChildServiceTierExtensionPath(entry) {
  return typeof entry === "string" && entry.endsWith(`${sep}service-tier${sep}extension.mjs`)
}

/**
 * Load the child-safe in-process factories that correspond to a full-candidate
 * profile. Provider registration stays on the injected parent ModelRuntime;
 * only notes owner, tool guards and the role system prompt are installed into
 * the child session.
 */
export async function loadPiChildInProcessFactories({
  root,
  agentDir,
  includeContextNotes = true,
  includeGuards = true,
  includeRolePrompt = true,
  settingsManager,
  propagateEnv = false,
  env = process.env,
  serviceTier,
} = {}) {
  const tier = requestedServiceTier(serviceTier)
  const profile = resolvePiChildProviderProfile({
    root,
    agentDir,
    includeContextNotes,
    includeGuards,
    includeRolePrompt,
    ...(tier === undefined ? {} : { serviceTier: tier }),
  })
  const factories = []
  for (const entry of profile.rpcExtensions) {
    if (isChildNotesExtensionPath(entry)) {
      const { createContextNotesExtension } = await import(pathToFileURL(entry).href)
      // A4 required the notes owner on children; do not pass enabled:true — that
      // freezes liveSwitch and blocks session_start from re-resolving the parent mode.
      // propagateEnv:false keeps adoptContextMode from writing process.env, so a
      // parent session in the same process keeps its own compaction/notes gates.
      factories.push({
        name: "context-notes",
        factory: createContextNotesExtension({ agentDir, settingsManager, env, propagateEnv }),
      })
    } else if (isChildGuardExtensionPath(entry)) {
      const { createStockChildGuardExtension } = await import(pathToFileURL(entry).href)
      factories.push({ name: "child-guards", factory: createStockChildGuardExtension() })
    } else if (isChildRolePromptExtensionPath(entry)) {
      const { createStockChildRolePromptExtension } = await import(pathToFileURL(entry).href)
      let childEnv = env
      if (!childEnv?.RUBATO_RUN_STARTED_AT) {
        const activeRuns = globalThis[Symbol.for("rubato.elapsedTime.activeRuns")]
        const cwdKey = typeof settingsManager?.getCwd === "function" ? `cwd:${settingsManager.getCwd()}` : undefined
        const inherited = activeRuns instanceof Map && cwdKey ? activeRuns.get(cwdKey) : undefined
        if (Number.isFinite(inherited) && inherited > 0) {
          childEnv = { ...childEnv, RUBATO_RUN_STARTED_AT: String(inherited) }
        }
      }
      factories.push({ name: "rubato-role-prompt", factory: createStockChildRolePromptExtension({ env: childEnv }) })
    } else if (isChildServiceTierExtensionPath(entry)) {
      const { createServiceTierFeature } = await import(pathToFileURL(entry).href)
      // In-process children share the parent process. The tier rides the factory option,
      // never RUBATO_SERVICE_TIER, so the parent and siblings cannot observe it.
      const feature = createServiceTierFeature({
        agentDir,
        ...(settingsManager === undefined ? {} : { settingsManagerFactory: () => settingsManager }),
        initialTier: tier,
        readServiceTierEnv: false,
      })
      factories.push({ name: "service-tier", factory: feature.extension })
    }
  }
  return factories
}

/**
 * Create an in-process child session that actually runs child-safe extensions.
 * Passing factories to a ResourceLoader is not enough: stock getExtensions() is
 * empty until reload(), and session_start (notes owner registration) only fires
 * from bindExtensions().
 */
export async function createStockChildInProcessSession(options = {}, {
  createAgentSession,
  DefaultResourceLoader,
  extensionFactories = [],
} = {}) {
  if (typeof createAgentSession !== "function") throw new TypeError("stock child in-process session requires createAgentSession")
  if (typeof DefaultResourceLoader !== "function") throw new TypeError("stock child in-process session requires DefaultResourceLoader")
  const cwd = options.cwd
  const agentDir = options.agentDir
  const settingsManager = options.settingsManager
  if (typeof cwd !== "string" || cwd.length === 0) throw new Error("stock child in-process session requires cwd")
  if (typeof agentDir !== "string" || agentDir.length === 0) throw new Error("stock child in-process session requires agentDir")
  if (!settingsManager) throw new Error("stock child in-process session requires settingsManager")
  // The child loads what the lead and a child in its own process load: the user's own extensions
  // (a billing guard and tools among them), skills, prompt templates, themes and the project's
  // instruction files (AGENTS.md / CLAUDE.md). The agent role prompt tells a subagent to read its
  // brief with Skill(dispatched); a child that could not see that skill reported it "not in this
  // environment". Rubato's own features come from the child factories below.
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories,
  })
  await resourceLoader.reload()
  // A child factory that fails to load stops the child; a user extension that fails to load is left
  // out and the child runs, as the lead does.
  const errors = (resourceLoader.getExtensions()?.errors ?? []).filter((entry) => String(entry?.path ?? "").startsWith("<inline:"))
  if (errors.length > 0) throw new Error(`child extension load failed: ${JSON.stringify(errors)}`)
  const customTools = Array.isArray(options.customTools)
    ? options.customTools.filter((tool) => !CHILD_OWNED_FILE_TOOLS.has(tool?.name))
    : options.customTools
  const created = await createAgentSession({ ...options, resourceLoader, customTools })
  const session = created?.session ?? created
  if (typeof session?.bindExtensions !== "function") {
    throw new Error("stock child in-process session did not expose bindExtensions")
  }
  await session.bindExtensions({
    mode: "print",
    uiContext: {
      notify() {},
      setStatus() {},
    },
  })
  return session
}

/**
 * Resolve the staged, patched *unbundled* stock Pi RPC entry. The stage receipt
 * owns this path; we never infer it from package exports or a global CLI.
 */
export function resolveStockRpcEntry({ root } = {}) {
  if (typeof root !== "string" || root.length === 0) {
    throw new Error("stock Pi RPC entry requires the staged runtime root")
  }
  const entry = join(root, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "rpc-entry.js")
  if (!existsSync(entry)) {
    throw new Error(`stock Pi patchable RPC entry is missing: ${entry}`)
  }
  return entry
}

/**
 * Runtime injection for senpi-task's generic RPC spawner.
 *
 * We deliberately return no executable. That makes buildRpcSpawn use
 * `execPath + patchable dist/rpc-entry.js`, so a child cannot
 * accidentally select a globally installed `senpi`/`pi` binary. The parent
 * process's Node/Bun runtime is still used to execute the selected stock
 * entrypoint.
 */
export function createPiRpcSpawnRuntime({
  rpcEntry,
  execPath = process.execPath,
  platform = process.platform,
  parentEnv = process.env,
  metaUrl = import.meta.url,
} = {}) {
  if (typeof rpcEntry !== "string" || rpcEntry.length === 0) {
    throw new Error("createPiRpcSpawnRuntime requires runtime.patchableRpcEntry")
  }
  if (!existsSync(rpcEntry) || !/[\\/]node_modules[\\/]@earendil-works[\\/]pi-coding-agent[\\/]dist[\\/]rpc-entry\.js$/.test(rpcEntry)) {
    throw new Error(`stock Pi runtime requires the staged unbundled Pi RPC entry: ${rpcEntry}`)
  }
  return {
    isBunBinary: process.versions?.bun !== undefined || /(?:\$bunfs|~BUN|%7EBUN)/.test(metaUrl),
    execPath,
    platform,
    parentEnv,
    sessionDirEnvName: "PI_CODING_AGENT_SESSION_DIR",
    resolveRpcEntry: () => rpcEntry,
    // `buildRpcSpawn` still calls this legacy-named hook; the value is a
    // stock-specific policy and does not resolve SENPI_BIN or PATH.
    resolveSenpiExecutable: () => null,
    // Path only. buildRpcSpawn appends it when that child requested a tier.
    serviceTierExtension: serviceTierExtensionPath(join(dirname(rpcEntry), "..", "..", "..", "..")),
    // Path only. buildRpcSpawn boots every task child through it; rpcEntry stays the model probe's anchor.
    childRpcEntry: childRpcEntryPath(join(dirname(rpcEntry), "..", "..", "..", "..")),
  }
}

export function childRpcEntryPath(root) {
  return join(root, "rubato-features", "child-runtime", "child-rpc-entry.mjs")
}

/**
 * How the dream child (`rubato dream`) runs on this engine: the parent's Node,
 * the staged pi CLI, and the child provider extension. The child boots with
 * `--no-extensions`, which stops discovery but still loads explicit `-e`
 * entries, so the providers ride here and nothing else from the parent does.
 */
export function resolvePiMemoryChildLaunch({ root, execPath = process.execPath } = {}) {
  if (typeof root !== "string" || root.length === 0) throw new Error("memory child launch requires the staged runtime root")
  const cli = join(root, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js")
  const providers = join(root, "rubato-features", "child-runtime", "provider-extension.mjs")
  for (const entry of [cli, providers]) {
    if (!existsSync(entry)) throw new Error(`memory child launch entry is missing: ${entry}`)
  }
  // Without the notes extension a history-notes session refuses every request
  // (engine-gate), and history-notes is the default. A one-shot print child
  // has no notes window to keep, so it runs in summary mode.
  return Object.freeze({
    command: execPath,
    prefixArgs: Object.freeze([cli, "-e", providers]),
    env: Object.freeze({ RUBATO_CONTEXT_MODE: "summary" }),
  })
}

export const PI_PACKAGE = STOCK_PACKAGE
export const PI_RPC_ENTRY = STOCK_RPC_ENTRY
