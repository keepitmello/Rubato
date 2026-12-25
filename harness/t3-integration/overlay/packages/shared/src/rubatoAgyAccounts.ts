// Rubato: the Antigravity accounts as Settings > Providers > Antigravity ACP, the desktop's model
// picker and the phone's thread settings all show them. Accounts are Google logins, and the system
// prompts (agy agents) run on them. One T3 Antigravity instance pairs one agy agent with one login.
// Instances without RUBATO_LOCAL_AGY_ISOLATED all use the login the official agy CLI holds;
// each isolated instance keeps its own Google profile (server RubatoLocalAgy.ts), as does a plain
// T3 Antigravity instance that names no agy agent, unless RUBATO_LOCAL_AGY_LOGIN names the isolated
// instance whose profile it runs on. So the lead and another agent on one login are one account
// with two system prompts, not two accounts.

const LOCAL_AGY_AGENT = "RUBATO_LOCAL_AGY_AGENT";
const LOCAL_AGY_ISOLATED = "RUBATO_LOCAL_AGY_ISOLATED";
export const LOCAL_AGY_LOGIN = "RUBATO_LOCAL_AGY_LOGIN";

// A value may also be a secret reference; only plain strings name an agent or the isolated flag.
type Environment = ReadonlyArray<{ readonly name: string; readonly value: unknown }> | undefined;

export interface AgyInstanceInput {
  readonly displayName?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly environment?: Environment;
}

export interface AgyLiveInput {
  readonly status: string;
  readonly auth?: { readonly status?: string | undefined } | undefined;
  readonly models: ReadonlyArray<{ readonly name: string }>;
}

/** One system prompt: the T3 instance the composer's picker shows as its own group. */
export interface AgyPrompt {
  readonly instanceId: string;
  readonly name: string;
  /** The agy agent (`~/.gemini/config/agents/<agent>.md`) it runs. */
  readonly agent: string | null;
  readonly enabled: boolean;
}

/** connected · checking (no live status yet) · signin (isolated, an agent on it is not signed in) · absent (CLI login not ready) · off */
export type AgyAccountState = "connected" | "checking" | "signin" | "absent" | "off";

export interface AgyAccount {
  /** "agy-cli" for the CLI login; for an isolated login, the instance that holds the sign-in. */
  readonly key: string;
  readonly isolated: boolean;
  /** The isolated login's name; null for the CLI login, which the page names itself. */
  readonly name: string | null;
  readonly state: AgyAccountState;
  readonly models: ReadonlyArray<string>;
  readonly prompts: ReadonlyArray<AgyPrompt>;
}

export const AGY_CLI_ACCOUNT_KEY = "agy-cli";

const valueOf = (environment: Environment, name: string) => {
  const value = environment?.find((entry) => entry.name === name)?.value;
  return typeof value === "string" ? value.trim() : "";
};

/** Its own Google profile: flagged isolated, or a plain T3 Antigravity instance without an agy agent. */
export function isIsolatedAgy(environment: Environment): boolean {
  return !valueOf(environment, LOCAL_AGY_AGENT) || /^(1|true)$/i.test(valueOf(environment, LOCAL_AGY_ISOLATED));
}

/** The isolated instance whose sign-in this one runs on: itself unless it names another. */
export function agyLoginOwner(instanceId: string, environment: Environment): string {
  return valueOf(environment, LOCAL_AGY_LOGIN) || instanceId;
}

function promptOf(instanceId: string, instance: AgyInstanceInput): AgyPrompt {
  return {
    instanceId,
    name: instance.displayName?.trim() || instanceId,
    agent: valueOf(instance.environment, LOCAL_AGY_AGENT) || null,
    enabled: instance.enabled !== false,
  };
}

function modelsOf(prompts: ReadonlyArray<AgyPrompt>, live: ReadonlyMap<string, AgyLiveInput>): string[] {
  for (const prompt of prompts) {
    const models = live.get(prompt.instanceId)?.models ?? [];
    if (prompt.enabled && models.length > 0) return models.map((model) => model.name);
  }
  return [];
}

function cliState(prompts: ReadonlyArray<AgyPrompt>, live: ReadonlyMap<string, AgyLiveInput>): AgyAccountState {
  const enabled = prompts.filter((prompt) => prompt.enabled);
  if (enabled.length === 0) return "off";
  if (enabled.some((prompt) => live.get(prompt.instanceId)?.status === "ready")) return "connected";
  if (enabled.some((prompt) => !live.has(prompt.instanceId))) return "checking";
  return "absent";
}

// The agents on one isolated login share its stored sign-in, but each instance keeps its own sign-in
// state. An agent that found the login signed out speaks for the whole login, so the row never says
// connected while that agent cannot run.
function isolatedState(
  holder: AgyPrompt,
  prompts: ReadonlyArray<AgyPrompt>,
  live: ReadonlyMap<string, AgyLiveInput>,
): AgyAccountState {
  if (!holder.enabled) return "off";
  const views = prompts.filter((prompt) => prompt.enabled).map((prompt) => live.get(prompt.instanceId));
  if (views.some((view) => view?.auth?.status === "unauthenticated")) return "signin";
  return views.some((view) => view?.auth?.status === "authenticated" || view?.status === "ready")
    ? "connected"
    : "signin";
}

/**
 * The holder's status for the login's sign-in controls. When another agent on the login found it
 * signed out, the holder's own "signed in" would hide the way to sign in again.
 */
export function agySignInView<Live extends { readonly auth: { readonly status: string } }>(
  account: Pick<AgyAccount, "state">,
  live: Live,
): Live {
  return account.state === "signin" && live.auth.status === "authenticated"
    ? ({ ...live, auth: { ...live.auth, status: "unauthenticated" } } as Live)
    : live;
}

/** The CLI login first (when any instance uses it), then each isolated login in the given order. */
export function agyAccounts(
  entries: ReadonlyArray<readonly [string, AgyInstanceInput]>,
  live: ReadonlyMap<string, AgyLiveInput>,
): ReadonlyArray<AgyAccount> {
  const cli = entries.filter(([, instance]) => !isIsolatedAgy(instance.environment)).map(([id, i]) => promptOf(id, i));
  const accounts: AgyAccount[] = [];
  if (cli.length > 0) {
    accounts.push({
      key: AGY_CLI_ACCOUNT_KEY,
      isolated: false,
      name: null,
      state: cliState(cli, live),
      models: modelsOf(cli, live),
      prompts: cli,
    });
  }
  // Each isolated login, at its first instance; the owner's prompt leads it and names it.
  const logins = new Map<string, { owner: AgyPrompt | undefined; prompts: AgyPrompt[] }>();
  for (const [id, instance] of entries) {
    if (!isIsolatedAgy(instance.environment)) continue;
    const key = agyLoginOwner(id, instance.environment);
    const login = logins.get(key) ?? { owner: undefined, prompts: [] };
    const prompt = promptOf(id, instance);
    if (id === key) login.owner = prompt;
    else login.prompts.push(prompt);
    logins.set(key, login);
  }
  for (const [key, login] of logins) {
    const prompts = login.owner ? [login.owner, ...login.prompts] : login.prompts;
    const holder = login.owner ?? prompts[0]!;
    accounts.push({
      key,
      isolated: true,
      name: holder.name,
      state: isolatedState(holder, prompts, live),
      models: modelsOf(prompts, live),
      prompts,
    });
  }
  return accounts;
}

const PICKER_TAG = /\[([^\]]+)\]\s*$/;

/**
 * The `[tag]` an account's Gemini rows carry in the Rubato picker ("Neon 4 [sub2]"), read back off
 * the rows, or null when it has none (the primary login's rows are plain "Neon 4"). The engine tags
 * a login with its custom name, else the `[tag]` in its display name, else that name
 * (pi-server companion-agy.mjs `agyAccountRawLabel`).
 */
export function agyPickerTag(
  account: Pick<AgyAccount, "key" | "name">,
  customName: string | undefined,
  pickerNames: ReadonlyArray<string>,
): string | null {
  const tags = new Set(pickerNames.flatMap((name) => {
    const tag = PICKER_TAG.exec(name)?.[1]?.trim();
    return tag ? [tag] : [];
  }));
  const named = account.name?.trim();
  const candidates = [customName?.trim(), named ? PICKER_TAG.exec(named)?.[1]?.trim() : undefined, named, account.key];
  return candidates.find((candidate): candidate is string => Boolean(candidate) && tags.has(candidate!)) ?? null;
}

/** The nav line's numbers. A login still being checked counts as connected, as its row says "Checking…". */
export function agyAccountsSummary(accounts: ReadonlyArray<AgyAccount>): {
  readonly connected: number;
  readonly total: number;
  readonly off: boolean;
} {
  return {
    connected: accounts.filter((account) => account.state === "connected" || account.state === "checking").length,
    total: accounts.length,
    off: accounts.length > 0 && accounts.every((account) => account.state === "off"),
  };
}

export interface AgyPickerAgent {
  readonly instanceId: string;
  readonly label: string;
}

export interface AgyPickerAccount {
  /** The instance that stands for the login in a picker: the login's lead when it has one. */
  readonly railId: string;
  readonly label: string;
  readonly agents: ReadonlyArray<AgyPickerAgent>;
}

const LEAD_AGENT = "rubato-lead";
const RUBATO_PI_DRIVER = "rubato-pi";
const ANTIGRAVITY_DRIVER = "antigravity";
const EFFORT_OPTION_IDS = new Set([
  "thought_level",
  "reasoningEffort",
  "thinking",
  "effort",
  "reasoning_effort",
]);
const ORDINARY_EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const LEGACY_THINKING_SUFFIX = /^((?:gemini-(?:\d[\w.-]*?|helium)|claude-(?:opus|sonnet)-5-5))-(minimal|low|medium|high|xhigh|max)$/i;

type PickerInstances = Readonly<Record<string, (AgyInstanceInput & { readonly driver?: unknown }) | null | undefined>>;

/**
 * The logins among the instances a picker shows, in the picker's order. Pickers show each login
 * once, and the agents on it are a choice above its models, the lead first as "Rubato".
 */
export function agyPickerAccounts(
  instances: PickerInstances | undefined,
  shownIds: ReadonlyArray<string>,
  accountNames?: Readonly<Record<string, string>>,
): ReadonlyArray<AgyPickerAccount> {
  const entries = shownIds.flatMap((id) => {
    const instance = instances?.[id];
    return instance?.driver === "antigravity" ? [[id, instance] as const] : [];
  });
  return agyAccounts(entries, new Map()).flatMap((account) => {
    const agents = account.prompts
      .map((prompt) => ({
        instanceId: prompt.instanceId,
        label: prompt.agent === LEAD_AGENT ? "Rubato" : (prompt.agent ?? prompt.name),
        lead: prompt.agent === LEAD_AGENT,
      }))
      // .sort() on a fresh array keeps the settings order among the rest.
      .sort((left, right) => Number(right.lead) - Number(left.lead))
      .map(({ instanceId, label }) => ({ instanceId, label }));
    if (agents.length === 0) return [];
    const customName = accountNames?.[account.key]?.trim();
    return [
      {
        railId: agents[0]!.instanceId,
        label: customName || (account.isolated ? (account.name ?? "Antigravity") : "Antigravity"),
        agents,
      },
    ];
  });
}

export interface UnifiedAgyModelDescriptor {
  readonly id: string;
  readonly type?: string | undefined;
  readonly options?: ReadonlyArray<{ readonly id: string }> | undefined;
}

export interface UnifiedAgyModelLike {
  readonly slug: string;
  readonly capabilities?: {
    readonly optionDescriptors?: ReadonlyArray<UnifiedAgyModelDescriptor> | undefined;
  } | null | undefined;
}

export interface UnifiedAgyProviderLike {
  readonly instanceId: string;
  readonly driver?: unknown;
  readonly driverKind?: unknown;
  readonly enabled?: boolean | undefined;
  readonly models?: ReadonlyArray<UnifiedAgyModelLike> | undefined;
}

export interface UnifiedAgyOptionSelection {
  readonly id: string;
  readonly value: string | boolean;
}

export interface UnifiedAgySelectionLike {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: ReadonlyArray<UnifiedAgyOptionSelection> | undefined;
}

export interface UnifiedAgyFavoriteLike {
  readonly provider: string;
  readonly model: string;
}

export interface AgyUnifiedAccountAlias {
  readonly alias: string;
  readonly ownerInstanceId: string;
  readonly primary: boolean;
  readonly label: string | null;
}

export interface LegacyLocalAgyMigrationResult {
  readonly selection: {
    readonly instanceId: string;
    readonly model: string;
    readonly options?: ReadonlyArray<UnifiedAgyOptionSelection> | undefined;
  };
  readonly migratedFromInstanceId: string;
  readonly customAgent: string | null;
}

/** Whether an instance config is a Rubato local Antigravity instance (carries RUBATO_LOCAL_AGY_AGENT). */
export function isLocalAgyInstanceConfig(
  instance: (AgyInstanceInput & { readonly driver?: unknown }) | null | undefined,
): boolean {
  return Boolean(
    instance &&
    instance.driver === ANTIGRAVITY_DRIVER &&
    valueOf(instance.environment, LOCAL_AGY_AGENT).length > 0,
  );
}

/** The `RUBATO_LOCAL_AGY_AGENT` name on a local Antigravity instance, or null for any other instance. */
export function localAgyAgentOf(
  instance: (AgyInstanceInput & { readonly driver?: unknown }) | null | undefined,
): string | null {
  if (!instance || instance.driver !== ANTIGRAVITY_DRIVER) return null;
  return valueOf(instance.environment, LOCAL_AGY_AGENT) || null;
}

/** A user-authored custom local Antigravity agent name (anything other than `rubato-lead`), or null. */
export function customLocalAgyAgentOf(
  instance: (AgyInstanceInput & { readonly driver?: unknown }) | null | undefined,
): string | null {
  const agent = localAgyAgentOf(instance);
  return agent && agent !== LEAD_AGENT ? agent : null;
}

function agyBracketTag(displayName: string | undefined): string {
  const match = /\[([^\]]+)\]\s*$/.exec(String(displayName ?? "").trim());
  return match ? match[1]!.trim() : "";
}

function agyAccountRawLabel(
  instanceId: string,
  instance: AgyInstanceInput,
  accountNames: Readonly<Record<string, string>> | undefined,
): string {
  const isolated = /^(1|true)$/i.test(valueOf(instance.environment, LOCAL_AGY_ISOLATED));
  const accountKey = isolated ? instanceId : AGY_CLI_ACCOUNT_KEY;
  const customName = typeof accountNames?.[accountKey] === "string" ? accountNames[accountKey]!.trim() : "";
  if (customName) return customName;
  const tag = agyBracketTag(instance.displayName);
  if (tag) return tag;
  const display = String(instance.displayName ?? "").trim();
  if (display && !/^(antigravity|루바토\s*리드)$/i.test(display)) return display;
  return isolated ? instanceId : "main";
}

/**
 * Computes the unified `agy/<alias>/*` account aliases for every local Antigravity login,
 * matching `companion-agy.mjs` (`listConfiguredAgyAccounts`) primary & alias rules.
 * Map keys are `"agy-cli"` (for the CLI login) or the isolated login owner's `instanceId`.
 */
export function agyUnifiedAccountAliases(
  instances: PickerInstances | undefined,
  accountNames?: Readonly<Record<string, string>> | undefined,
): ReadonlyMap<string, AgyUnifiedAccountAlias> {
  const eligible = Object.entries(instances ?? {}).filter(([, inst]) => {
    if (!inst || inst.enabled === false || inst.driver !== ANTIGRAVITY_DRIVER) return false;
    const cfg = (inst as { readonly config?: { readonly binaryPath?: unknown; readonly authMethod?: unknown } }).config;
    if (cfg) {
      if (typeof cfg.binaryPath !== "string") return false;
      const bin = cfg.binaryPath.trim();
      // Blank binaryPath uses T3's managed Antigravity runtime; only reject relative non-empty paths.
      if (bin !== "" && !/^(?:\/|[A-Za-z]:[\\/])/.test(bin)) return false;
    }
    if (cfg && cfg.authMethod !== undefined && cfg.authMethod !== "" && cfg.authMethod !== "oauth-personal") {
      return false;
    }
    return (
      valueOf(inst.environment, LOCAL_AGY_AGENT) === LEAD_AGENT &&
      !valueOf(inst.environment, LOCAL_AGY_LOGIN)
    );
  });
  if (eligible.length === 0) return new Map();

  const entries = eligible.map(([instanceId, inst]) => {
    const isolated = /^(1|true)$/i.test(valueOf(inst!.environment, LOCAL_AGY_ISOLATED));
    const accountKey = isolated ? instanceId : AGY_CLI_ACCOUNT_KEY;
    const rawLabel = agyAccountRawLabel(instanceId, inst!, accountNames);
    return { instanceId, isolated, accountKey, rawLabel };
  });

  const primaryEntry =
    entries.find((entry) => /^(main|default)$/i.test(entry.rawLabel)) ??
    entries.find((entry) => !entry.isolated) ??
    entries.find((entry) => /^agy-rubato-lead-main\d*$/i.test(entry.instanceId));

  const usedAliases = new Set<string>();
  const assignAlias = (entry: (typeof entries)[number], isPrimary: boolean): string => {
    const safe = /^[\w.:-]+$/.test(entry.rawLabel) ? entry.rawLabel.toLowerCase() : "";
    const candidates = isPrimary ? ["main", safe, entry.instanceId] : [safe, entry.instanceId];
    for (const candidate of candidates) {
      if (candidate && !usedAliases.has(candidate)) {
        usedAliases.add(candidate);
        return candidate;
      }
    }
    usedAliases.add(entry.instanceId);
    return entry.instanceId;
  };

  const ordered = primaryEntry
    ? [primaryEntry, ...entries.filter((entry) => entry !== primaryEntry)]
    : [...entries];
  const result = new Map<string, AgyUnifiedAccountAlias>();
  for (const entry of ordered) {
    const primary = Boolean(primaryEntry && entry === primaryEntry);
    const alias = assignAlias(entry, primary);
    result.set(entry.accountKey, {
      alias,
      ownerInstanceId: entry.instanceId,
      primary,
      label: primary ? null : entry.rawLabel,
    });
  }
  return result;
}

/** Resolves the unified `agy/<alias>` alias for any local Antigravity instance (lead or custom agent). */
function agyUnifiedAccountForInstance(
  instanceId: string,
  instances: PickerInstances | undefined,
  accountNames?: Readonly<Record<string, string>> | undefined,
): AgyUnifiedAccountAlias | null {
  const inst = instances?.[instanceId];
  if (!isLocalAgyInstanceConfig(inst)) return null;
  const aliases = agyUnifiedAccountAliases(instances, accountNames);
  const isolated = /^(1|true)$/i.test(valueOf(inst!.environment, LOCAL_AGY_ISOLATED));
  const accountKey = isolated ? agyLoginOwner(instanceId, inst!.environment) : AGY_CLI_ACCOUNT_KEY;
  return aliases.get(accountKey) ?? null;
}

export function agyUnifiedAliasForInstance(
  instanceId: string,
  instances: PickerInstances | undefined,
  accountNames?: Readonly<Record<string, string>> | undefined,
): string | null {
  // If the login owner is disabled or absent from eligible lead instances, do not synthesize an
  // alias from displayName: that could collide with another active Google account's alias.
  return agyUnifiedAccountForInstance(instanceId, instances, accountNames)?.alias ?? null;
}

/** Finds the `rubato-pi` provider exposing unified `agy/*` models, or null when none exist. */
export function findUnifiedRubatoPiProvider<T extends UnifiedAgyProviderLike>(
  providers: ReadonlyArray<T> | null | undefined,
): T | null {
  if (!providers || providers.length === 0) return null;
  const matches = providers.filter(
    (provider) =>
      (provider.driver ?? provider.driverKind) === RUBATO_PI_DRIVER &&
      provider.enabled !== false &&
      (provider.models ?? []).some((model) => model.slug.startsWith("agy/")),
  );
  return matches[0] ?? null;
}

export function hasUnifiedPiAgyModelsInProviders(
  providers: ReadonlyArray<UnifiedAgyProviderLike> | null | undefined,
): boolean {
  return findUnifiedRubatoPiProvider(providers) !== null;
}

function clampReasoningEffort(
  requested: string,
  offeredValues: ReadonlyArray<string>,
): string | undefined {
  const lower = requested.trim().toLowerCase();
  const exact = offeredValues.find((value) => value.toLowerCase() === lower);
  if (exact) return exact;
  const idx = ORDINARY_EFFORT_ORDER.indexOf(lower as (typeof ORDINARY_EFFORT_ORDER)[number]);
  if (idx < 0) return undefined;
  const down = ORDINARY_EFFORT_ORDER.slice(0, idx)
    .reverse()
    .find((level) => offeredValues.includes(level));
  const up = ORDINARY_EFFORT_ORDER.slice(idx + 1).find((level) => offeredValues.includes(level));
  return idx >= ORDINARY_EFFORT_ORDER.indexOf("high")
    ? (down ?? up)
    : (up ?? down);
}

function extractLegacyEffort(
  options: ReadonlyArray<UnifiedAgyOptionSelection> | undefined,
  suffixEffort: string | undefined,
): string | undefined {
  for (const option of options ?? []) {
    if (EFFORT_OPTION_IDS.has(option.id) && typeof option.value === "string" && option.value.trim()) {
      return option.value.trim().toLowerCase();
    }
  }
  return suffixEffort;
}

/**
 * Maps a legacy local-AGY `antigravity` selection onto the corresponding unified `rubato-pi`
 * `agy/<alias>/<model>` model (translating `thought_level` -> `reasoningEffort`).
 * Returns null when the selection is not a local-AGY instance or when `rubato-pi` does not
 * expose unified `agy/*` models; non-local Antigravity instances are never modified.
 */
export function mapLegacyLocalAgySelection(
  selection: UnifiedAgySelectionLike | null | undefined,
  input: {
    readonly instances: PickerInstances | undefined;
    readonly accountNames?: Readonly<Record<string, string>> | undefined;
    readonly providers: ReadonlyArray<UnifiedAgyProviderLike> | null | undefined;
  },
): LegacyLocalAgyMigrationResult | null {
  if (!selection) return null;
  const sourceInst = input.instances?.[selection.instanceId];
  if (!isLocalAgyInstanceConfig(sourceInst)) return null;
  const rubatoPi = findUnifiedRubatoPiProvider(input.providers);
  if (!rubatoPi) return null;
  const piModels = rubatoPi.models ?? [];
  const agyModels = piModels.filter((model) => model.slug.startsWith("agy/"));
  if (agyModels.length === 0) return null;

  const unifiedAccount = agyUnifiedAccountForInstance(selection.instanceId, input.instances, input.accountNames);
  if (!unifiedAccount) return null;
  // Prefer immutable instanceId slugs (`agy/<ownerInstanceId>/<model>`), falling back to legacy alias slugs.
  const accountSegments = unifiedAccount.ownerInstanceId === unifiedAccount.alias
    ? [unifiedAccount.ownerInstanceId]
    : [unifiedAccount.ownerInstanceId, unifiedAccount.alias];
  const rawModel = String(selection.model ?? "").trim();
  const isDefaultPlaceholder = rawModel === "" || rawModel === "default";
  const suffixMatch = !isDefaultPlaceholder ? LEGACY_THINKING_SUFFIX.exec(rawModel) : null;
  const baseModel = suffixMatch ? suffixMatch[1]! : rawModel;
  const suffixEffort = suffixMatch ? suffixMatch[2]!.toLowerCase() : undefined;

  const findBySlug = (slug: string) => agyModels.find((model) => model.slug === slug);
  let targetModel: UnifiedAgyModelLike | undefined;
  let extractedEffort: string | undefined;

  if (!isDefaultPlaceholder) {
    for (const seg of accountSegments) {
      targetModel = findBySlug(`agy/${seg}/${rawModel}`);
      if (targetModel) break;
      if (suffixMatch) {
        targetModel = findBySlug(`agy/${seg}/${baseModel}`);
        if (targetModel) {
          extractedEffort = suffixEffort;
          break;
        }
      }
    }
  }
  if (!targetModel) {
    for (const seg of accountSegments) {
      const prefix = `agy/${seg}/`;
      targetModel = agyModels.find((model) => model.slug.startsWith(prefix));
      if (targetModel) break;
    }
  }
  if (!targetModel) return null;

  const effort = extractLegacyEffort(selection.options, extractedEffort);
  let mappedOptions: ReadonlyArray<UnifiedAgyOptionSelection> | undefined;
  if (effort) {
    const descriptor = targetModel.capabilities?.optionDescriptors?.find(
      (item) => item.id === "reasoningEffort" && item.type === "select" && (item.options?.length ?? 0) > 0,
    );
    const resolvedEffort = descriptor?.options
      ? clampReasoningEffort(
          effort,
          descriptor.options.map((option) => option.id),
        )
      : effort;
    if (resolvedEffort) {
      mappedOptions = [{ id: "reasoningEffort", value: resolvedEffort }];
    }
  }

  return {
    selection: {
      instanceId: rubatoPi.instanceId,
      model: targetModel.slug,
      ...(mappedOptions ? { options: mappedOptions } : {}),
    },
    migratedFromInstanceId: selection.instanceId,
    customAgent: customLocalAgyAgentOf(sourceInst),
  };
}

/** Convenience wrapper that returns the mapped `rubato-pi` selection or the original selection unchanged. */
export function normalizeUnifiedAgySelection<T extends UnifiedAgySelectionLike | null | undefined>(
  selection: T,
  input: {
    readonly instances: PickerInstances | undefined;
    readonly accountNames?: Readonly<Record<string, string>> | undefined;
    readonly providers: ReadonlyArray<UnifiedAgyProviderLike> | null | undefined;
  },
): T {
  if (!selection) return selection;
  const mapped = mapLegacyLocalAgySelection(selection, input);
  return (mapped ? mapped.selection : selection) as T;
}

/**
 * Maps saved legacy local-AGY favorites onto their unified `rubato-pi` `agy/<alias>/<model>`
 * counterparts and deduplicates against existing `rubato-pi` favorites.
 */
export function normalizeUnifiedAgyFavorites<T extends UnifiedAgyFavoriteLike>(
  favorites: ReadonlyArray<T>,
  input: {
    readonly instances: PickerInstances | undefined;
    readonly accountNames?: Readonly<Record<string, string>> | undefined;
    readonly providers: ReadonlyArray<UnifiedAgyProviderLike> | null | undefined;
  },
): ReadonlyArray<T> {
  if (favorites.length === 0) return favorites;
  if (!hasUnifiedPiAgyModelsInProviders(input.providers)) return favorites;
  const seen = new Set<string>();
  const out: T[] = [];
  for (const favorite of favorites) {
    const mapped = mapLegacyLocalAgySelection(
      { instanceId: favorite.provider, model: favorite.model },
      input,
    );
    const normalized = mapped
      ? ({ ...favorite, provider: mapped.selection.instanceId, model: mapped.selection.model } as T)
      : favorite;
    const key = `${normalized.provider}\0${normalized.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

/**
 * Computes the exact `setModelFavorites` patch entries needed to toggle a star on
 * `(targetProvider, targetModel)` without leaving behind legacy local-AGY ghost entries.
 */
export function unifiedAgyFavoriteToggleChanges(
  rawFavorites: ReadonlyArray<UnifiedAgyFavoriteLike>,
  targetProvider: string,
  targetModel: string,
  input: {
    readonly instances: PickerInstances | undefined;
    readonly accountNames?: Readonly<Record<string, string>> | undefined;
    readonly providers: ReadonlyArray<UnifiedAgyProviderLike> | null | undefined;
  },
): {
  readonly nextFavorite: boolean;
  readonly changes: ReadonlyArray<{ readonly provider: string; readonly model: string; readonly favorite: boolean }>;
} {
  const matched: Array<UnifiedAgyFavoriteLike> = [];
  const seen = new Set<string>();
  const pushUnique = (entry: UnifiedAgyFavoriteLike) => {
    const key = `${entry.provider}\0${entry.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    matched.push(entry);
  };
  for (const favorite of rawFavorites) {
    if (favorite.provider === targetProvider && favorite.model === targetModel) {
      pushUnique(favorite);
      continue;
    }
    const mapped = mapLegacyLocalAgySelection(
      { instanceId: favorite.provider, model: favorite.model },
      input,
    );
    if (
      mapped &&
      mapped.selection.instanceId === targetProvider &&
      mapped.selection.model === targetModel
    ) {
      pushUnique(favorite);
    }
  }
  if (matched.length > 0) {
    const changes = matched.map((entry) => ({
      provider: entry.provider,
      model: entry.model,
      favorite: false,
    }));
    if (!seen.has(`${targetProvider}\0${targetModel}`)) {
      changes.unshift({ provider: targetProvider, model: targetModel, favorite: false });
    }
    return { nextFavorite: false, changes };
  }
  return {
    nextFavorite: true,
    changes: [{ provider: targetProvider, model: targetModel, favorite: true }],
  };
}

export interface NextAgyAccountSlot {
  readonly id: string;
  readonly defaultLabel: string;
}

/**
 * Picks the instance id and default display name for a newly added Google account.
 * When no enabled Antigravity login currently owns the primary (`main`) slot, the new
 * account takes the main slot so it is not labeled `[sub]`; otherwise it takes the
 * next free `sub` slot.
 */
export function nextAgyAccountSlot(
  entries: ReadonlyArray<readonly [string, AgyInstanceInput]>,
  accountNames?: Readonly<Record<string, string>> | undefined,
): NextAgyAccountSlot {
  const existingIds = new Set(entries.map(([id]) => id));
  const hasPrimary = entries.some(([id, instance]) => {
    if (instance.enabled === false) return false;
    if (valueOf(instance.environment, LOCAL_AGY_AGENT) !== LEAD_AGENT) return false;
    if (valueOf(instance.environment, LOCAL_AGY_LOGIN)) return false;
    const isolated = /^(1|true)$/i.test(valueOf(instance.environment, LOCAL_AGY_ISOLATED));
    if (!isolated) return true;
    return (
      /^(main|default)$/i.test(agyAccountRawLabel(id, instance, accountNames)) ||
      /^agy-rubato-lead-main\d*$/i.test(id)
    );
  });
  if (!hasPrimary) {
    if (!existingIds.has("agy-rubato-lead-main")) {
      return { id: "agy-rubato-lead-main", defaultLabel: "Main" };
    }
    for (let index = 2; index < 100; index += 1) {
      const id = `agy-rubato-lead-main${index}`;
      if (!existingIds.has(id)) {
        return { id, defaultLabel: "Main" };
      }
    }
  }
  if (!existingIds.has("agy-rubato-lead-sub")) {
    return { id: "agy-rubato-lead-sub", defaultLabel: "Antigravity [sub]" };
  }
  for (let index = 2; index < 100; index += 1) {
    const id = `agy-rubato-lead-sub${index}`;
    if (!existingIds.has(id)) {
      return { id, defaultLabel: `Antigravity [sub${index}]` };
    }
  }
  const suffix = Date.now().toString(36);
  return { id: `agy-rubato-lead-${suffix}`, defaultLabel: `Antigravity [${suffix}]` };
}
