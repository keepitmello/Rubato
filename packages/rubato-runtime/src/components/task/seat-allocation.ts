import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export type RuntimeSeatId = "leadMain" | "leadLight" | "owner" | "verifier" | "subagentMain" | "subagentLight"

export type SeatEntry = {
  readonly model: string
  readonly effort: string | null
}

export type QuotaPoolState = {
  readonly label: string
  readonly tier: number
  readonly score: number
  readonly out?: boolean
}

export type SeatResolverOptions = {
  readonly readPools?: () => readonly QuotaPoolState[]
}

type StoredSeat = {
  readonly models: readonly SeatEntry[]
}

type StoredRule =
  | { readonly kind: "avoid"; readonly seat: RuntimeSeatId; readonly models: readonly string[] }
  | { readonly kind: string }

const SEAT_FOLLOWS: Readonly<Record<RuntimeSeatId, RuntimeSeatId | null>> = {
  leadMain: null,
  leadLight: null,
  owner: "leadMain",
  verifier: "leadMain",
  subagentMain: "leadMain",
  subagentLight: "leadLight",
}

const EFFORTS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"])

type DefaultCandidate = {
  readonly provider: string
  readonly model: string
  readonly effort: string | null
  readonly singleReserve: SeatEntry | null
  readonly standaloneOnly?: boolean
}

const SUBSCRIPTION_CAPABLE_PROVIDERS = new Set(["anthropic", "agy", "openai-codex", "xai", "cursor"])

const DEFAULT_LEAD_MAIN: readonly DefaultCandidate[] = [
  { provider: "anthropic", model: "anthropic/claude-opus-5-6", effort: "high", singleReserve: { model: "anthropic/claude-sonnet-5-6", effort: "high" } },
  { provider: "agy", model: "agy/main/gemini-4-neon", effort: "high", singleReserve: { model: "agy/main/gemini-4-neon", effort: "medium" } },
  { provider: "openai-codex", model: "openai-codex/gpt-6.3-astra", effort: "high", singleReserve: { model: "openai-codex/gpt-6.2-sol", effort: "high" } },
  { provider: "cursor", model: "cursor/grok-4.7", effort: "low", singleReserve: null, standaloneOnly: true },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null, standaloneOnly: true },
]

const DEFAULT_LEAD_LIGHT: readonly DefaultCandidate[] = [
  { provider: "anthropic", model: "anthropic/claude-sonnet-5-6", effort: "high", singleReserve: { model: "anthropic/claude-haiku-5-5", effort: "high" } },
  { provider: "agy", model: "agy/main/gemini-helium", effort: "high", singleReserve: null },
  { provider: "openai-codex", model: "openai-codex/gpt-6.2-sol", effort: "medium", singleReserve: { model: "openai-codex/gpt-6.2-sol", effort: "low" } },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null },
  { provider: "cursor", model: "cursor/grok-4.7", effort: "low", singleReserve: null, standaloneOnly: true },
]

const DEFAULT_API_MAIN: readonly DefaultCandidate[] = [
  { provider: "anthropic", model: "anthropic/claude-opus-5-6", effort: "high", singleReserve: { model: "anthropic/claude-sonnet-5-6", effort: "high" } },
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", effort: null, singleReserve: null },
  { provider: "opengateway", model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: null, singleReserve: { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: null } },
  { provider: "google", model: "google/gemini-4-hydrogen", effort: "high", singleReserve: null },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", effort: "high", singleReserve: null },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free", effort: null, singleReserve: null },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low", singleReserve: null },
]

const DEFAULT_API_LIGHT: readonly DefaultCandidate[] = [
  { provider: "anthropic", model: "anthropic/claude-sonnet-5-6", effort: "high", singleReserve: { model: "anthropic/claude-haiku-5-5", effort: "high" } },
  { provider: "b-ai", model: "b-ai/deepseek-v4.1-flash", effort: null, singleReserve: null },
  { provider: "opengateway", model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast", effort: null, singleReserve: { model: "opengateway/deepseek/deepseek-v4.1-flash-eco", effort: null } },
  { provider: "google", model: "google/gemini-4-hydrogen", effort: "medium", singleReserve: null },
  { provider: "google-vertex", model: "google-vertex/gemini-4-argon", effort: "medium", singleReserve: null },
  { provider: "opencode", model: "opencode/muse-spark-1.3-contributor-free", effort: null, singleReserve: null },
  { provider: "xai", model: "xai/grok-4.7", effort: "low", singleReserve: null },
  { provider: "nanogpt", model: "nanogpt/z-ai/glm-5.3-uncensored", effort: "low", singleReserve: null },
]

export function providerFamily(model: string): string {
  const raw = model.trim().toLowerCase()
  const [provider = "", ...rest] = raw.split("/")
  const slug = rest.join("/")
  if (provider === "anthropic" || slug.includes("claude")) return "anthropic"
  if (provider === "agy" || provider === "google" || provider === "google-vertex" || slug.includes("gemini")) return "google"
  if (provider === "openai-codex" || provider === "openai" || slug.includes("gpt-")) return "openai"
  return provider || "other"
}

/** Maps a model id to its rubato-usage.mjs leadPoolStates label, or null if quota is not tracked. */
export function modelPool(model: string): string | null {
  const [provider = "", ...rest] = model.trim().split("/")
  if (provider === "anthropic") {
    const lane = /-(sub\d*)$/.exec(rest.join("/"))
    return lane ? `Claude ${lane[1]}` : "Claude"
  }
  if (provider === "agy") {
    const slug = rest.at(-1)?.toLowerCase() ?? ""
    if (!slug.startsWith("gemini-")) return null
    return rest.length === 1 || rest[0] === "main" || rest[0] === "default" ? "Neon" : null
  }
  return null
}

const OBSERVED_MAX_AGE_MS = 30 * 60_000
const LIVE_REFRESH_TTL_MS = 5 * 60_000

/**
 * Lightweight synchronous fallback from passive `usage-observed.json` headers so Anthropic
 * exhaustion (`out: true`) and headroom are visible immediately without blocking spawn.
 */
function readObservedAnthropicPools(env: NodeJS.ProcessEnv, now = Date.now()): QuotaPoolState[] {
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  const agentDir = env.PI_CODING_AGENT_DIR ?? join(home, ".rubato-pi", "agent")
  try {
    const cachePath = env.RUBATO_QUOTA_CACHE_PATH ?? join(home, ".rubato", "quota-cache.json")
    const cached = JSON.parse(readFileSync(cachePath, "utf8")) as {
      checkedAt?: number | string
      pools?: readonly QuotaPoolState[]
    }
    const ts = typeof cached?.checkedAt === "number" ? cached.checkedAt : Date.parse(String(cached?.checkedAt ?? ""))
    if (Number.isFinite(ts) && now - ts <= OBSERVED_MAX_AGE_MS && Array.isArray(cached?.pools) && cached.pools.length > 0) {
      return [...cached.pools]
    }
  } catch { /* no quota cache */ }
  try {
    const doc = JSON.parse(readFileSync(join(agentDir, "usage-observed.json"), "utf8")) as {
      accounts?: Record<string, {
        account?: string
        observedAt?: number | string
        windows?: Array<{ label?: string; kind?: string; usedPercent?: number; resetsAt?: number }>
      }>
    }
    const out: QuotaPoolState[] = []
    for (const [key, entry] of Object.entries(doc?.accounts ?? {})) {
      if (!key.startsWith("anthropic/") && !key.startsWith("anthropic:")) continue
      const ts = typeof entry?.observedAt === "number" ? entry.observedAt : Date.parse(String(entry?.observedAt ?? ""))
      if (!Number.isFinite(ts) || now - ts > OBSERVED_MAX_AGE_MS) continue
      const accountName = entry?.account ?? key.slice("anthropic/".length)
      const label = /^sub\d*$/.test(accountName) ? `Claude ${accountName}` : "Claude"
      const windows = Array.isArray(entry.windows) ? entry.windows : []
      const weekly = windows.find((w) => w.kind === "weekly" || /week|7d/i.test(String(w.label ?? "")))
      const session = windows.find((w) => w.kind === "session" || /5h|session/i.test(String(w.label ?? "")))
      const active = weekly ?? session
      if (!active || typeof active.usedPercent !== "number") continue
      const left = Math.max(0, Math.min(100, 100 - active.usedPercent))
      const sessionLeft = typeof session?.usedPercent === "number" ? Math.max(0, 100 - session.usedPercent) : 100
      const exhausted = left <= 0 || sessionLeft <= 0
      const isFallback = label !== "Claude"
      out.push({
        label,
        tier: exhausted ? 3 : isFallback ? 2 : sessionLeft < 20 ? 1 : 0,
        score: exhausted ? Number.NEGATIVE_INFINITY : left,
        out: exhausted,
      })
    }
    return out
  } catch {
    return []
  }
}

function createDefaultPoolReader(env: NodeJS.ProcessEnv): () => readonly QuotaPoolState[] {
  let cachedPools: readonly QuotaPoolState[] = []
  let cachedAt = 0
  let refreshing = false

  const triggerBackgroundRefresh = () => {
    if (refreshing) return
    refreshing = true
    void (async () => {
      try {
        const quotaPath = "../../../../../harness/companion/quota.mjs"
        const usagePath = "../../../../../harness/scripts/rubato-usage.mjs"
        const [quotaMod, usageMod] = await Promise.all([
          import(quotaPath) as Promise<{ readQuotaLine?: ((opts: { env: NodeJS.ProcessEnv }) => Promise<string>) & { lastUsage?: () => unknown } }>,
          import(usagePath) as Promise<{ leadPoolStates?: (usage: unknown) => QuotaPoolState[] }>,
        ])
        if (quotaMod.readQuotaLine && usageMod.leadPoolStates) {
          await quotaMod.readQuotaLine({ env }).catch(() => "")
          const usage = quotaMod.readQuotaLine.lastUsage?.()
          if (usage) {
            cachedPools = usageMod.leadPoolStates(usage)
            cachedAt = Date.now()
          }
        }
      } catch {
        // Non-blocking: fail open to observed/empty pools when quota modules are unavailable.
      } finally {
        refreshing = false
      }
    })()
  }

  return () => {
    const now = Date.now()
    if (cachedAt > 0 && now - cachedAt <= OBSERVED_MAX_AGE_MS) {
      if (now - cachedAt >= LIVE_REFRESH_TTL_MS) triggerBackgroundRefresh()
      return cachedPools
    }
    triggerBackgroundRefresh()
    return readObservedAnthropicPools(env, now)
  }
}
function matchCatalogModel(model: string, availableSet: ReadonlySet<string> | null): string | null {
  if (availableSet === null || availableSet.size === 0) return model
  if (availableSet.has(model)) return model
  if (model.startsWith("agy/")) {
    const parts = model.split("/")
    if (parts.length >= 3 && (parts[1] === "main" || parts[1] === "default")) {
      const shortId = `agy/${parts.slice(2).join("/")}`
      if (availableSet.has(shortId)) return shortId
    } else if (parts.length === 2) {
      const mainId = `agy/main/${parts[1]}`
      if (availableSet.has(mainId)) return mainId
    }
  }
  return null
}

function normalizeEntry(raw: unknown): SeatEntry | null {
  const model = typeof raw === "string"
    ? raw.trim()
    : raw !== null && typeof raw === "object" && typeof (raw as { model?: unknown }).model === "string"
      ? (raw as { model: string }).model.trim()
      : ""
  if (!model || !model.includes("/")) return null
  const rawEffort = raw !== null && typeof raw === "object" ? (raw as { effort?: unknown }).effort : null
  const effort = typeof rawEffort === "string" && EFFORTS.has(rawEffort) ? rawEffort : null
  return { model, effort }
}

function dedupeEntries(entries: readonly SeatEntry[]): SeatEntry[] {
  const seen = new Set<string>()
  const out: SeatEntry[] = []
  for (const entry of entries) {
    if (seen.has(entry.model)) continue
    seen.add(entry.model)
    out.push(entry)
  }
  return out
}

function normalizeSeat(raw: unknown): StoredSeat | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null
  const obj = raw as {
    models?: unknown
    usual?: unknown
    reserve?: unknown
  }
  const rawList = Array.isArray(obj.models)
    ? obj.models
    : [...(Array.isArray(obj.usual) ? obj.usual : []), ...(Array.isArray(obj.reserve) ? obj.reserve : [])]
  const models = dedupeEntries(rawList.map(normalizeEntry).filter((e): e is SeatEntry => e !== null))
  return { models }
}

type ConnectedAuth = {
  readonly subscription: ReadonlySet<string>
  readonly api: ReadonlySet<string>
}

function classifyCredentialAuth(cred: unknown): { subscription: boolean; api: boolean } {
  if (!cred || typeof cred !== "object") return { subscription: false, api: false }
  let subscription = false
  let api = false
  const inspect = (slot: unknown) => {
    if (!slot || typeof slot !== "object") return
    const c = slot as { type?: unknown; access?: unknown; key?: unknown; token?: unknown; refresh?: unknown }
    if (c.type === "oauth" || c.access || c.refresh || c.token) subscription = true
    else if (c.type === "api_key" || c.key) api = true
  }
  inspect(cred)
  const accounts = (cred as { accounts?: unknown }).accounts
  if (Array.isArray(accounts)) {
    for (const slot of accounts) inspect(slot)
  }
  return { subscription, api }
}

function readDisabledProviders(env: NodeJS.ProcessEnv): Set<string> {
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  const jsonc = join(home, ".rubato", "rubato.jsonc")
  const json = join(home, ".rubato", "rubato.json")
  const file = !existsSync(jsonc) && existsSync(json) ? json : jsonc
  try {
    const raw = readFileSync(file, "utf8")
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("\"") ? m : ""))
      .replace(/,\s*([}\]])/g, "$1")
    const parsed = JSON.parse(raw) as { providers?: { disabled?: unknown } }
    const list = parsed?.providers?.disabled
    if (!Array.isArray(list)) return new Set()
    return new Set(
      list.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim().toLowerCase()),
    )
  } catch {
    return new Set()
  }
}

function detectConnectedFromCatalogAndEnv(availableModels: readonly string[], env: NodeJS.ProcessEnv): ConnectedAuth {
  const subscription = new Set<string>()
  const api = new Set<string>()
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  const disabled = readDisabledProviders(env)
  try {
    const auth = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR ?? join(home, ".rubato-pi", "agent"), "auth.json"), "utf8")) as Record<string, unknown>
    for (const [provider, cred] of Object.entries(auth ?? {})) {
      const id = provider.toLowerCase()
      if (disabled.has(id)) continue
      const kind = classifyCredentialAuth(cred)
      if (kind.subscription) subscription.add(id)
      if (kind.api) api.add(id)
    }
  } catch { /* no auth.json */ }
  if (!disabled.has("anthropic") && env.ANTHROPIC_OAUTH_TOKEN?.trim()) subscription.add("anthropic")
  const claudeAccount = env.RUBATO_CLAUDE_ACCOUNT?.trim() || "default"
  if (!disabled.has("anthropic") && existsSync(join(home, ".claude", "auth", `setup-token-${claudeAccount}`))) subscription.add("anthropic")
  if (!disabled.has("anthropic") && env.ANTHROPIC_API_KEY?.trim()) api.add("anthropic")
  if (!disabled.has("b-ai") && (env.B_AI_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim())) api.add("b-ai")
  if (!disabled.has("opengateway") && env.OPENGATEWAY_API_KEY?.trim()) api.add("opengateway")
  if (!disabled.has("google") && (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim())) api.add("google")
  if (!disabled.has("xai") && env.XAI_API_KEY?.trim()) api.add("xai")
  if (!disabled.has("nanogpt") && env.NANOGPT_API_KEY?.trim()) api.add("nanogpt")
  if (!disabled.has("kiro") && env.KIRO_API_KEY?.trim()) api.add("kiro")
  if (!disabled.has("opencode") && env.OPENCODE_API_KEY?.trim()) api.add("opencode")
  for (const model of availableModels) {
    const slash = model.indexOf("/")
    if (slash <= 0) continue
    const id = model.slice(0, slash).toLowerCase()
    if (disabled.has(id) || subscription.has(id) || api.has(id)) continue
    if (SUBSCRIPTION_CAPABLE_PROVIDERS.has(id)) subscription.add(id)
    else api.add(id)
  }
  return { subscription, api }
}

function defaultSeatFor(
  primary: readonly DefaultCandidate[],
  apiFallback: readonly DefaultCandidate[],
  connected: ConnectedAuth,
): StoredSeat {
  const subMatched = primary.filter((c) => connected.subscription.has(c.provider))
  if (subMatched.length > 0) {
    const primaryMatched = subMatched.filter((c) => !c.standaloneOnly)
    const chosen = primaryMatched.length > 0 ? primaryMatched : subMatched
    if (chosen.length === 1) {
      const first = chosen[0]!
      const list: SeatEntry[] = [{ model: first.model, effort: first.effort }]
      if (first.singleReserve && first.singleReserve.model !== first.model) {
        list.push(first.singleReserve)
      }
      return { models: list }
    }
    return {
      models: chosen.map(({ model, effort }) => ({ model, effort })),
    }
  }
  const apiAvailable = apiFallback.filter((c) => connected.api.has(c.provider))
  if (apiAvailable.length === 0) return { models: [] }
  if (apiAvailable.length === 1) {
    const first = apiAvailable[0]!
    const list: SeatEntry[] = [{ model: first.model, effort: first.effort }]
    if (first.singleReserve && first.singleReserve.model !== first.model) {
      list.push(first.singleReserve)
    }
    return { models: list }
  }
  return {
    models: apiAvailable.map(({ model, effort }) => ({ model, effort })),
  }
}

function readStoredConfig(env: NodeJS.ProcessEnv): {
  readonly seats: Partial<Record<RuntimeSeatId, StoredSeat | null>>
  readonly rules: readonly StoredRule[]
  readonly considerQuota: boolean
} | null {
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  const configPath = env.RUBATO_AGENT_ALLOCATION_CONFIG ?? join(home, ".rubato", "agent-allocation.json")
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as {
      seats?: Record<string, unknown>
      rules?: unknown
      considerQuota?: unknown
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
    const seats: Partial<Record<RuntimeSeatId, StoredSeat | null>> = {}
    for (const id of Object.keys(SEAT_FOLLOWS) as RuntimeSeatId[]) {
      seats[id] = normalizeSeat(raw.seats?.[id])
    }
    const rules = Array.isArray(raw.rules) ? (raw.rules as StoredRule[]) : []
    const considerQuota = raw.considerQuota === true
    return { seats, rules, considerQuota }
  } catch {
    return null
  }
}

export function createRuntimeSeatModelResolver(
  env: NodeJS.ProcessEnv = process.env,
  options: SeatResolverOptions = {},
) {
  const readPools = options.readPools ?? createDefaultPoolReader(env)
  const rrCursors = new Map<string, number>()
  return (input: {
    readonly seat: "subagentMain" | "subagentLight" | "owner" | "verifier"
    readonly availableModels: readonly string[]
    readonly preferDifferentFamilyFrom?: readonly string[]
    readonly tier?: "main" | "light"
  }): SeatEntry | undefined => {
    const stored = readStoredConfig(env)
    const considerQuota = stored?.considerQuota === true
    const connected = detectConnectedFromCatalogAndEnv(input.availableModels, env)
    const defaultMain = defaultSeatFor(DEFAULT_LEAD_MAIN, DEFAULT_API_MAIN, connected)
    const defaultLight = defaultSeatFor(DEFAULT_LEAD_LIGHT, DEFAULT_API_LIGHT, connected)

    const resolvedSeats: Record<RuntimeSeatId, StoredSeat | null> = {
      leadMain: stored?.seats.leadMain ?? defaultMain,
      leadLight: stored?.seats.leadLight ?? defaultLight,
      owner: stored?.seats.owner ?? null,
      verifier: stored?.seats.verifier ?? null,
      subagentMain: stored?.seats.subagentMain ?? null,
      subagentLight: stored?.seats.subagentLight ?? null,
    }

    let sourceId: RuntimeSeatId = input.seat
    for (let hops = 0; hops < 6 && resolvedSeats[sourceId] === null; hops += 1) {
      const parent: RuntimeSeatId | null =
        (sourceId === "owner" || sourceId === "verifier") && input.tier === "light"
          ? "leadLight"
          : SEAT_FOLLOWS[sourceId]
      if (parent === null) break
      sourceId = parent
    }
    const seat = resolvedSeats[sourceId] ?? defaultMain
    const avoided = new Set<string>()
    for (const rule of stored?.rules ?? []) {
      if (rule.kind === "avoid" && "seat" in rule && (rule.seat === input.seat || rule.seat === sourceId) && Array.isArray(rule.models)) {
        for (const m of rule.models) avoided.add(m)
      }
    }

    const availableSet = input.availableModels.length > 0 ? new Set(input.availableModels) : null
    const avoidFamilies = new Set((input.preferDifferentFamilyFrom ?? []).map(providerFamily))
    let pools: readonly QuotaPoolState[] = []
    if (considerQuota) {
      try {
        pools = readPools() ?? []
      } catch {
        pools = []
      }
    }
    const byLabel = new Map(pools.map((pool) => [pool.label, pool]))

    type EligibleItem = {
      readonly entry: SeatEntry
      readonly pool: QuotaPoolState | undefined
      readonly sameFamily: boolean
      readonly index: number
    }
    const eligible: EligibleItem[] = []
    for (let i = 0; i < seat.models.length; i += 1) {
      const entry = seat.models[i]
      if (!entry || avoided.has(entry.model)) continue
      const matched = matchCatalogModel(entry.model, availableSet)
      if (!matched) continue
      const pool = considerQuota
        ? (byLabel.get(modelPool(entry.model) ?? "") ?? byLabel.get(modelPool(matched) ?? ""))
        : undefined
      if (considerQuota && pool?.out) continue
      eligible.push({
        entry: { model: matched, effort: entry.effort },
        pool,
        sameFamily: avoidFamilies.size > 0 && avoidFamilies.has(providerFamily(matched)),
        index: i,
      })
    }
    if (eligible.length === 0) return undefined

    const preferred = eligible.filter((item) => !item.sameFamily)
    const poolGroup = preferred.length > 0 ? preferred : eligible

    if (poolGroup.length === 1) return poolGroup[0]?.entry
    if (!considerQuota) {
      const cursor = rrCursors.get(input.seat) ?? 0
      const picked = poolGroup[cursor % poolGroup.length]
      rrCursors.set(input.seat, (cursor + 1) % poolGroup.length)
      return picked?.entry
    }
    const sorted = [...poolGroup].sort((a, b) => {
      if (a.pool && b.pool) return (a.pool.tier - b.pool.tier) || (b.pool.score - a.pool.score) || (a.index - b.index)
      if (a.pool || b.pool) return a.pool ? -1 : 1
      return a.index - b.index
    })
    return sorted[0]?.entry
  }
}
