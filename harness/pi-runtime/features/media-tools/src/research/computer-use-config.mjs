import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_COMPUTER_USE_THINKING = "low";
export const VALID_THINKING_LEVELS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const VALID_COMPUTER_USE_TIERS = Object.freeze(["fast", "standard", "deep", "visual"]);
export const DEFAULT_COMPUTER_USE_TIER = "standard";

const PREFERRED_COMPUTER_USE_MODELS_BY_TIER = Object.freeze({
	fast: [
		{ provider: "anthropic", model: "anthropic/claude-haiku-5-5" },
		{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
		{ provider: "google", model: "google/gemini-4-hydrogen" },
		{ provider: "agy", model: "agy/gemini-4-hydrogen" },
		{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
		{ provider: "xai", model: "xai/grok-4.7" },
	],
	standard: [
		{ provider: "anthropic", model: "anthropic/claude-sonnet-5-5" },
		{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
		{ provider: "google", model: "google/gemini-4-hydrogen" },
		{ provider: "agy", model: "agy/gemini-4-hydrogen" },
		{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
		{ provider: "xai", model: "xai/grok-4.7" },
	],
	deep: [
		{ provider: "anthropic", model: "anthropic/claude-opus-5-5" },
		{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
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

export function normalizeComputerUseTier(tier, fallback = DEFAULT_COMPUTER_USE_TIER) {
	if (typeof tier !== "string") return fallback;
	const lower = tier.trim().toLowerCase();
	return VALID_COMPUTER_USE_TIERS.includes(lower) ? lower : fallback;
}

export function computerUseSupportedOnPlatform(platform = process.platform) {
	return platform === "darwin";
}

export function resolveDefaultComputerUseModel(env = process.env, tier = DEFAULT_COMPUTER_USE_TIER) {
	const home = env.HOME ?? env.USERPROFILE ?? homedir();
	const agentDir = env.PI_CODING_AGENT_DIR ?? join(home, ".rubato-pi", "agent");
	const authPath = join(agentDir, "auth.json");
	if (!existsSync(authPath)) return null;
	const connected = new Set();
	try {
		const auth = JSON.parse(readFileSync(authPath, "utf8"));
		for (const [provider, cred] of Object.entries(auth || {})) {
			if (cred && typeof cred === "object" && (cred.access || cred.key || cred.token || cred.refresh)) {
				connected.add(provider);
			}
		}
	} catch {
		return null;
	}
	const normalized = normalizeComputerUseTier(tier, DEFAULT_COMPUTER_USE_TIER);
	const candidates = PREFERRED_COMPUTER_USE_MODELS_BY_TIER[normalized] ?? PREFERRED_COMPUTER_USE_MODELS_BY_TIER.standard;
	for (const candidate of candidates) {
		if (connected.has(candidate.provider)) return candidate.model;
	}
	return null;
}

export function resolveComputerUseModelForTier(settings, tier = DEFAULT_COMPUTER_USE_TIER, env = process.env) {
	const normalized = normalizeComputerUseTier(tier, DEFAULT_COMPUTER_USE_TIER);
	const configured = settings?.models?.[normalized];
	if (typeof configured === "string" && configured.trim()) return configured.trim();
	if (normalized !== DEFAULT_COMPUTER_USE_TIER) {
		const standard = settings?.models?.standard;
		if (typeof standard === "string" && standard.trim()) return standard.trim();
	}
	return resolveDefaultComputerUseModel(env, normalized);
}

export function autoComputerUseThinkingForTier(tier = DEFAULT_COMPUTER_USE_TIER, fallback = DEFAULT_COMPUTER_USE_THINKING) {
	const normalized = normalizeComputerUseTier(tier, DEFAULT_COMPUTER_USE_TIER);
	if (normalized === "fast") return "low";
	if (normalized === "deep") return "high";
	if (normalized === "visual") return "medium";
	return fallback;
}

export function resolveComputerUseThinkingForTier(settings, tier = DEFAULT_COMPUTER_USE_TIER, explicitEffort = undefined) {
	if (typeof explicitEffort === "string" && explicitEffort.trim()) return explicitEffort.trim();
	const normalized = normalizeComputerUseTier(tier, DEFAULT_COMPUTER_USE_TIER);
	const perTier = settings?.thinkingByTier?.[normalized];
	if (typeof perTier === "string" && VALID_THINKING_LEVELS.includes(perTier)) return perTier;
	const base = typeof settings?.thinking === "string" && VALID_THINKING_LEVELS.includes(settings.thinking)
		? settings.thinking
		: DEFAULT_COMPUTER_USE_THINKING;
	return autoComputerUseThinkingForTier(normalized, base);
}

export function computerUseConfigPath(env = process.env) {
	return env.RUBATO_COMPUTER_USE_CONFIG
		?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "computer-use.json");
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

export function readComputerUseSettings({
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	const resolvedPath = configPath ?? computerUseConfigPath(env);
	const supported = computerUseSupportedOnPlatform(platform);
	const { config, error } = readRaw(resolvedPath);

	const rawModels = config?.models && typeof config.models === "object" && !Array.isArray(config.models)
		? config.models
		: {};
	const models = {};
	for (const tier of VALID_COMPUTER_USE_TIERS) {
		const raw = rawModels[tier];
		models[tier] = typeof raw === "string" && raw.trim() ? raw.trim() : null;
	}
	const savedThinking = typeof config?.thinking === "string" && VALID_THINKING_LEVELS.includes(config.thinking)
		? config.thinking
		: null;
	const rawThinkingByTier = config?.thinkingByTier && typeof config.thinkingByTier === "object" && !Array.isArray(config.thinkingByTier)
		? config.thinkingByTier
		: {};
	const thinkingByTier = {};
	for (const tier of VALID_COMPUTER_USE_TIERS) {
		const raw = rawThinkingByTier[tier];
		thinkingByTier[tier] = typeof raw === "string" && VALID_THINKING_LEVELS.includes(raw) ? raw : null;
	}

	const resolvedAutoModels = {};
	const resolvedAutoThinking = {};
	const baseThinking = savedThinking ?? DEFAULT_COMPUTER_USE_THINKING;
	for (const tier of VALID_COMPUTER_USE_TIERS) {
		resolvedAutoModels[tier] = resolveDefaultComputerUseModel(env, tier);
		resolvedAutoThinking[tier] = autoComputerUseThinkingForTier(tier, baseThinking);
	}

	return {
		supported,
		models,
		defaultModels: { fast: null, standard: null, deep: null, visual: null },
		resolvedAutoModels,
		thinking: baseThinking,
		defaultThinking: DEFAULT_COMPUTER_USE_THINKING,
		thinkingByTier,
		defaultThinkingByTier: { fast: null, standard: null, deep: null, visual: null },
		resolvedAutoThinking,
		configPath: resolvedPath,
		configError: error,
	};
}

export class ComputerUseSettingsError extends Error {
	constructor(code, message, field = undefined, status = 400) {
		super(message);
		this.code = code;
		this.field = field;
		this.status = status;
	}
}

export function writeComputerUseSettings(patch, {
	configPath,
	platform = process.platform,
	env = process.env,
} = {}) {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
		throw new ComputerUseSettingsError("invalid-payload", "Settings patch must be an object.");
	}
	const resolvedPath = configPath ?? computerUseConfigPath(env);
	const current = readComputerUseSettings({ configPath: resolvedPath, platform, env });

	const nextModels = { ...current.models };
	if (patch.models !== undefined) {
		if (!patch.models || typeof patch.models !== "object" || Array.isArray(patch.models)) {
			throw new ComputerUseSettingsError("invalid-models", "models must be an object keyed by tier.", "models");
		}
		for (const [tier, value] of Object.entries(patch.models)) {
			if (!VALID_COMPUTER_USE_TIERS.includes(tier)) {
				throw new ComputerUseSettingsError("invalid-tier", `Unknown computer-use tier: ${tier}. Must be one of: ${VALID_COMPUTER_USE_TIERS.join(", ")}.`, "models");
			}
			if (value === null || value === "") {
				nextModels[tier] = null;
			} else if (typeof value === "string" && value.trim()) {
				nextModels[tier] = value.trim();
			} else {
				throw new ComputerUseSettingsError("invalid-model", `models.${tier} must be a non-empty string or null.`, `models.${tier}`);
			}
		}
	}

	let nextThinking = current.thinking;
	if (patch.thinking !== undefined) {
		if (typeof patch.thinking !== "string" || !VALID_THINKING_LEVELS.includes(patch.thinking)) {
			throw new ComputerUseSettingsError("invalid-thinking", `thinking must be one of: ${VALID_THINKING_LEVELS.join(", ")}.`, "thinking");
		}
		nextThinking = patch.thinking;
	}

	const nextThinkingByTier = { ...current.thinkingByTier };
	if (patch.thinkingByTier !== undefined) {
		if (!patch.thinkingByTier || typeof patch.thinkingByTier !== "object" || Array.isArray(patch.thinkingByTier)) {
			throw new ComputerUseSettingsError("invalid-thinking-by-tier", "thinkingByTier must be an object keyed by tier.", "thinkingByTier");
		}
		for (const [tier, value] of Object.entries(patch.thinkingByTier)) {
			if (!VALID_COMPUTER_USE_TIERS.includes(tier)) {
				throw new ComputerUseSettingsError("invalid-tier", `Unknown computer-use tier: ${tier}. Must be one of: ${VALID_COMPUTER_USE_TIERS.join(", ")}.`, "thinkingByTier");
			}
			if (value === null || value === "" || value === "auto") {
				nextThinkingByTier[tier] = null;
			} else if (typeof value === "string" && VALID_THINKING_LEVELS.includes(value)) {
				nextThinkingByTier[tier] = value;
			} else {
				throw new ComputerUseSettingsError("invalid-thinking", `thinkingByTier.${tier} must be null or one of: ${VALID_THINKING_LEVELS.join(", ")}.`, `thinkingByTier.${tier}`);
			}
		}
	}

	const cleanModels = {};
	const cleanThinkingByTier = {};
	for (const tier of VALID_COMPUTER_USE_TIERS) {
		if (nextModels[tier]) cleanModels[tier] = nextModels[tier];
		if (nextThinkingByTier[tier]) cleanThinkingByTier[tier] = nextThinkingByTier[tier];
	}

	const payload = {
		...(Object.keys(cleanModels).length > 0 ? { models: cleanModels } : {}),
		...(Object.keys(cleanThinkingByTier).length > 0 ? { thinkingByTier: cleanThinkingByTier } : {}),
		thinking: nextThinking,
	};

	mkdirSync(dirname(resolvedPath), { recursive: true, mode: 0o700 });
	const tmpPath = `${resolvedPath}.${randomUUID()}.tmp`;
	writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
	renameSync(tmpPath, resolvedPath);

	return readComputerUseSettings({ configPath: resolvedPath, platform, env });
}
