import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { resolveModelChain, resolvePreferredCandidates } from "./worker-models.mjs";

export const DEFAULT_EGO_MODEL = null;
export const DEFAULT_EGO_THINKING = "low";
const browserSkills = new Map([["aside", "aside"], ["ego-browser", "ego"]]);
export const BROWSER_SKILL_NAMES = Object.freeze([...browserSkills.keys()]);
export const VALID_BACKENDS = Object.freeze([...browserSkills.values()]);

export function browserSkillSelector(env = process.env) {
	const { effectiveBackend } = readBrowserAgentSettings({ env });
	return name => {
		const owner = browserSkills.get(name.toLowerCase());
		return !owner || owner === effectiveBackend;
	};
}

export function inactiveBrowserCommand(command) {
	const name = command.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
	return browserSkills.has(name) && !browserSkillSelector()(name);
}
export const VALID_THINKING_LEVELS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const VALID_BROWSER_TIERS = Object.freeze(["fast", "standard", "deep", "visual"]);
export const DEFAULT_BROWSER_TIER = "standard";

const PREFERRED_EGO_MODELS_BY_TIER = Object.freeze({
	fast: [
		{ provider: "anthropic", model: "anthropic/claude-haiku-5-5" },
		{ provider: "openai-codex", model: "openai-codex/gpt-6-luna" },
		{ provider: "google", model: "google/gemini-4-hydrogen" },
		{ provider: "agy", model: "agy/gemini-4-hydrogen" },
		{ provider: "xai", model: "xai/grok-4.7" },
		{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
	],
	standard: [
		{ provider: "anthropic", model: "anthropic/claude-sonnet-5-5" },
		{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
		{ provider: "google", model: "google/gemini-4-hydrogen" },
		{ provider: "agy", model: "agy/gemini-4-hydrogen" },
		{ provider: "xai", model: "xai/grok-4.7" },
		{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
	],
	deep: [
		{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
		{ provider: "anthropic", model: "anthropic/claude-opus-5-5" },
		{ provider: "agy", model: "agy/gemini-4-neon" },
		{ provider: "google", model: "google/gemini-4-hydrogen" },
		{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
		{ provider: "xai", model: "xai/grok-4.7" },
	],
	visual: [
		{ provider: "anthropic", model: "anthropic/claude-sonnet-5-5" },
		{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
		{ provider: "agy", model: "agy/gemini-4-neon" },
		{ provider: "google", model: "google/gemini-4-hydrogen" },
		{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
		{ provider: "xai", model: "xai/grok-4.7" },
	],
});

export function normalizeBrowserTier(tier, fallback = DEFAULT_BROWSER_TIER) {
	if (typeof tier !== "string") return fallback;
	const lower = tier.trim().toLowerCase();
	return VALID_BROWSER_TIERS.includes(lower) ? lower : fallback;
}

export function resolveDefaultEgoModel(env = process.env, tier = DEFAULT_BROWSER_TIER) {
	const normalized = normalizeBrowserTier(tier, DEFAULT_BROWSER_TIER);
	return resolvePreferredCandidates(PREFERRED_EGO_MODELS_BY_TIER, normalized, env)[0] ?? null;
}

export function resolveEgoModelForTier(settings, tier = DEFAULT_BROWSER_TIER, env = process.env) {
	const normalized = normalizeBrowserTier(tier, DEFAULT_BROWSER_TIER);
	const configured = settings?.egoModels?.[normalized];
	if (typeof configured === "string" && configured.trim()) return configured.trim();
	if (normalized !== DEFAULT_BROWSER_TIER) {
		const standard = settings?.egoModels?.standard ?? settings?.egoModel;
		if (typeof standard === "string" && standard.trim()) return standard.trim();
	} else if (typeof settings?.egoModel === "string" && settings.egoModel.trim()) {
		return settings.egoModel.trim();
	}
	return resolveDefaultEgoModel(env, normalized);
}

export function resolveEgoModelCandidatesForTier(settings, tier = DEFAULT_BROWSER_TIER, env = process.env, explicitModel = undefined) {
	const normalized = normalizeBrowserTier(tier, DEFAULT_BROWSER_TIER);
	const configured = settings?.egoModels?.[normalized]
		|| (normalized !== DEFAULT_BROWSER_TIER ? (settings?.egoModels?.standard ?? settings?.egoModel) : settings?.egoModel);
	return resolveModelChain({
		preferredByTier: PREFERRED_EGO_MODELS_BY_TIER,
		configuredModel: configured,
		explicitModel,
		tier: normalized,
		env,
	});
}

export function autoEgoThinkingForTier(tier = DEFAULT_BROWSER_TIER, fallback = DEFAULT_EGO_THINKING) {
	const normalized = normalizeBrowserTier(tier, DEFAULT_BROWSER_TIER);
	if (normalized === "fast") return "low";
	if (normalized === "deep") return "high";
	if (normalized === "visual") return "medium";
	return fallback;
}

export function resolveEgoThinkingForTier(settings, tier = DEFAULT_BROWSER_TIER, explicitEffort = undefined) {
	if (typeof explicitEffort === "string" && explicitEffort.trim()) return explicitEffort.trim();
	const normalized = normalizeBrowserTier(tier, DEFAULT_BROWSER_TIER);
	const perTier = settings?.egoThinkingByTier?.[normalized];
	if (typeof perTier === "string" && VALID_THINKING_LEVELS.includes(perTier)) return perTier;
	const base = typeof settings?.egoThinking === "string" && VALID_THINKING_LEVELS.includes(settings.egoThinking)
		? settings.egoThinking
		: DEFAULT_EGO_THINKING;
	return autoEgoThinkingForTier(normalized, base);
}

export function browserAgentConfigPath(env = process.env) {
	return env.RUBATO_BROWSER_AGENT_CONFIG
		?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "browser-agent.json");
}

export function asideSupportedOnPlatform(platform = process.platform) {
	void platform;
	return true;
}

export function defaultBackendForPlatform(platform = process.platform) {
	void platform;
	return "aside";
}

export function asideCliSearchDirs({ platform = process.platform, env = process.env } = {}) {
	const home = env.HOME ?? env.USERPROFILE ?? homedir();
	const dirs = [];
	if (platform === "win32") {
		const installDir = typeof env.ASIDE_CLI_INSTALL_DIR === "string" ? env.ASIDE_CLI_INSTALL_DIR.trim() : "";
		if (installDir) {
			dirs.push(join(installDir, "current"), installDir);
		}
		const localAppData = (typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim())
			? env.LOCALAPPDATA.trim()
			: (home ? join(home, "AppData", "Local") : "");
		if (localAppData) {
			dirs.push(join(localAppData, "Aside", "CLI", "current"), join(localAppData, "Aside", "CLI"));
		}
	}
	if (home) {
		dirs.push(join(home, ".local", "bin"));
	}
	return [...new Set(dirs)];
}

function readRaw(configPath) {
	let text;
	try {
		text = readFileSync(configPath, "utf8");
	} catch (error) {
		if (error?.code === "ENOENT") return { config: null, error: null };
		return { config: null, error: "unreadable" };
	}
	try {
		const parsed = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { config: null, error: "invalid" };
		}
		return { config: parsed, error: null };
	} catch {
		return { config: null, error: "invalid" };
	}
}

export function readBrowserAgentSettings({
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	const resolvedPath = configPath ?? browserAgentConfigPath(env);
	const asideSupported = asideSupportedOnPlatform(platform);
	const defaultBackend = defaultBackendForPlatform(platform);
	const { config, error } = readRaw(resolvedPath);

	const savedBackend = typeof config?.backend === "string" && VALID_BACKENDS.includes(config.backend)
		? config.backend
		: null;
	const backend = savedBackend ?? defaultBackend;
	const effectiveBackend = !asideSupported && backend === "aside" ? "ego" : backend;

	const savedModel = typeof config?.egoModel === "string" && config.egoModel.trim()
		? config.egoModel.trim()
		: null;
	const rawModels = config?.egoModels && typeof config.egoModels === "object" && !Array.isArray(config.egoModels)
		? config.egoModels
		: {};
	const egoModels = {};
	for (const tier of VALID_BROWSER_TIERS) {
		const raw = rawModels[tier];
		const cleaned = typeof raw === "string" && raw.trim() ? raw.trim() : null;
		egoModels[tier] = cleaned ?? (tier === DEFAULT_BROWSER_TIER ? savedModel : null);
	}
	const savedThinking = typeof config?.egoThinking === "string" && VALID_THINKING_LEVELS.includes(config.egoThinking)
		? config.egoThinking
		: null;
	const rawThinkingByTier = config?.egoThinkingByTier && typeof config.egoThinkingByTier === "object" && !Array.isArray(config.egoThinkingByTier)
		? config.egoThinkingByTier
		: {};
	const egoThinkingByTier = {};
	for (const tier of VALID_BROWSER_TIERS) {
		const raw = rawThinkingByTier[tier];
		egoThinkingByTier[tier] = typeof raw === "string" && VALID_THINKING_LEVELS.includes(raw) ? raw : null;
	}

	const resolvedAutoModels = {};
	const resolvedAutoThinking = {};
	const baseThinking = savedThinking ?? DEFAULT_EGO_THINKING;
	for (const tier of VALID_BROWSER_TIERS) {
		resolvedAutoModels[tier] = resolveDefaultEgoModel(env, tier);
		resolvedAutoThinking[tier] = autoEgoThinkingForTier(tier, baseThinking);
	}

	return {
		backend: effectiveBackend,
		savedBackend,
		effectiveBackend,
		defaultBackend,
		asideSupported,
		egoModel: egoModels.standard,
		defaultEgoModel: DEFAULT_EGO_MODEL,
		egoModels,
		defaultEgoModels: { fast: null, standard: null, deep: null, visual: null },
		resolvedAutoModels,
		egoThinking: baseThinking,
		defaultEgoThinking: DEFAULT_EGO_THINKING,
		egoThinkingByTier,
		defaultEgoThinkingByTier: { fast: null, standard: null, deep: null, visual: null },
		resolvedAutoThinking,
		configPath: resolvedPath,
		configError: error,
	};
}

export class BrowserAgentSettingsError extends Error {
	constructor(code, message, field = undefined, status = 400) {
		super(message);
		this.code = code;
		this.field = field;
		this.status = status;
	}
}

export function writeBrowserAgentSettings(patch, {
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
		throw new BrowserAgentSettingsError("invalid-payload", "Settings patch must be an object.");
	}
	const resolvedPath = configPath ?? browserAgentConfigPath(env);
	const asideSupported = asideSupportedOnPlatform(platform);
	const current = readBrowserAgentSettings({ configPath: resolvedPath, platform, env });

	let nextBackend = current.effectiveBackend;
	if (patch.backend !== undefined) {
		if (typeof patch.backend !== "string" || !VALID_BACKENDS.includes(patch.backend)) {
			throw new BrowserAgentSettingsError("invalid-backend", `Backend must be one of: ${VALID_BACKENDS.join(", ")}.`, "backend");
		}
		if (patch.backend === "aside" && !asideSupported) {
			throw new BrowserAgentSettingsError("aside-unsupported", "Aside is only available on macOS.", "backend");
		}
		nextBackend = patch.backend;
	}

	const nextModels = { ...current.egoModels };
	if (patch.egoModel !== undefined) {
		if (patch.egoModel === null || patch.egoModel === "") {
			nextModels.standard = null;
		} else if (typeof patch.egoModel === "string" && patch.egoModel.trim()) {
			nextModels.standard = patch.egoModel.trim();
		} else {
			throw new BrowserAgentSettingsError("invalid-ego-model", "egoModel must be a non-empty string or null.", "egoModel");
		}
	}
	if (patch.egoModels !== undefined) {
		if (!patch.egoModels || typeof patch.egoModels !== "object" || Array.isArray(patch.egoModels)) {
			throw new BrowserAgentSettingsError("invalid-ego-models", "egoModels must be an object keyed by tier.", "egoModels");
		}
		for (const [tier, value] of Object.entries(patch.egoModels)) {
			if (!VALID_BROWSER_TIERS.includes(tier)) {
				throw new BrowserAgentSettingsError("invalid-ego-tier", `Unknown browser tier: ${tier}. Must be one of: ${VALID_BROWSER_TIERS.join(", ")}.`, "egoModels");
			}
			if (value === null || value === "") {
				nextModels[tier] = null;
			} else if (typeof value === "string" && value.trim()) {
				nextModels[tier] = value.trim();
			} else {
				throw new BrowserAgentSettingsError("invalid-ego-model", `egoModels.${tier} must be a non-empty string or null.`, `egoModels.${tier}`);
			}
		}
	}

	let nextThinking = current.egoThinking;
	if (patch.egoThinking !== undefined) {
		if (typeof patch.egoThinking !== "string" || !VALID_THINKING_LEVELS.includes(patch.egoThinking)) {
			throw new BrowserAgentSettingsError("invalid-ego-thinking", `egoThinking must be one of: ${VALID_THINKING_LEVELS.join(", ")}.`, "egoThinking");
		}
		nextThinking = patch.egoThinking;
	}

	const nextThinkingByTier = { ...current.egoThinkingByTier };
	if (patch.egoThinkingByTier !== undefined) {
		if (!patch.egoThinkingByTier || typeof patch.egoThinkingByTier !== "object" || Array.isArray(patch.egoThinkingByTier)) {
			throw new BrowserAgentSettingsError("invalid-ego-thinking-by-tier", "egoThinkingByTier must be an object keyed by tier.", "egoThinkingByTier");
		}
		for (const [tier, value] of Object.entries(patch.egoThinkingByTier)) {
			if (!VALID_BROWSER_TIERS.includes(tier)) {
				throw new BrowserAgentSettingsError("invalid-ego-tier", `Unknown browser tier: ${tier}. Must be one of: ${VALID_BROWSER_TIERS.join(", ")}.`, "egoThinkingByTier");
			}
			if (value === null || value === "" || value === "auto") {
				nextThinkingByTier[tier] = null;
			} else if (typeof value === "string" && VALID_THINKING_LEVELS.includes(value)) {
				nextThinkingByTier[tier] = value;
			} else {
				throw new BrowserAgentSettingsError("invalid-ego-thinking", `egoThinkingByTier.${tier} must be null or one of: ${VALID_THINKING_LEVELS.join(", ")}.`, `egoThinkingByTier.${tier}`);
			}
		}
	}

	const cleanEgoModels = {};
	const cleanThinkingByTier = {};
	for (const tier of VALID_BROWSER_TIERS) {
		if (nextModels[tier]) cleanEgoModels[tier] = nextModels[tier];
		if (nextThinkingByTier[tier]) cleanThinkingByTier[tier] = nextThinkingByTier[tier];
	}

	const payload = {
		backend: nextBackend,
		...(nextModels.standard ? { egoModel: nextModels.standard } : {}),
		...(Object.keys(cleanEgoModels).length > 0 ? { egoModels: cleanEgoModels } : {}),
		...(Object.keys(cleanThinkingByTier).length > 0 ? { egoThinkingByTier: cleanThinkingByTier } : {}),
		egoThinking: nextThinking,
	};

	mkdirSync(dirname(resolvedPath), { recursive: true, mode: 0o700 });
	const tmpPath = `${resolvedPath}.${randomUUID()}.tmp`;
	writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
	renameSync(tmpPath, resolvedPath);

	return readBrowserAgentSettings({ configPath: resolvedPath, platform, env });
}

/**
 * When Rubato runs inside packaged Electron (ELECTRON_RUN_AS_NODE=1), spawning detached
 * background workers (ego-browser-run, cua-worker-run, gemini-task-run, or their child pi)
 * on process.execPath (/Applications/Rubato.app/Contents/MacOS/Rubato) can register them in
 * macOS LaunchServices under app.rubato.t3 and block Squirrel ShipIt auto-updates.
 * Prefer a standalone system Node binary when available; otherwise fall back to process.execPath.
 */
export function resolveWorkerNode({
	env = process.env,
	execPath = process.execPath,
	isElectron = Boolean(process.versions?.electron),
	platform = process.platform,
	isExecutable,
} = {}) {
	if (!isElectron) return { command: execPath, stripElectronNode: false };
	const canExec = isExecutable ?? ((candidate) => {
		if (!candidate || candidate === execPath) return false;
		try { accessSync(candidate, fsConstants.X_OK); return true; } catch { return false; }
	});
	const binName = platform === "win32" ? "node.exe" : "node";
	const pathEntries = String(env?.PATH || "").split(delimiter).filter(Boolean).map((dir) => join(dir, binName));
	const candidates = [
		env?.RUBATO_NODE_BIN,
		...(platform === "darwin" ? ["/opt/homebrew/bin/node", "/usr/local/bin/node"] : []),
		...pathEntries,
	];
	for (const candidate of candidates) {
		if (candidate && candidate !== execPath && canExec(candidate)) {
			return { command: candidate, stripElectronNode: true };
		}
	}
	return { command: execPath, stripElectronNode: false };
}
