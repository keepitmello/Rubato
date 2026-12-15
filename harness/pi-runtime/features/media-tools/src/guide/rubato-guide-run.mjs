#!/usr/bin/env node
// Lightweight ephemeral Rubato Guide worker (modeled after Claude Code Guide).
// Answers questions about Rubato features, settings, shortcuts, and troubleshooting
// using the bundled canonical guide, skills/docs, and live user config state (read-only),
// running on the user's own connected model with zero thread-list pollution.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePiJsonOutput, resolvePiCliPath } from "../research/ego-browser-run.mjs";
import { resolveRubatoProviderOverlayPath } from "../research/worker-models.mjs";
import { parseAgySettings, primaryAgyInstance } from "../model-core/agy-accounts.mjs";
import { isAgyModelId, runAgyAcpTurn } from "../model-core/agy-acp-run.mjs";
import { readGuideSettings } from "./guide-config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const GUIDE_DOC_PATH = join(HERE, "rubato-guide.md");
const DEFAULT_TIMEOUT_MS = 90_000;

export function resolveHarnessRoot() {
	const candidates = [
		// Dev repo layout: harness/pi-runtime/features/media-tools/src/guide -> harness
		resolve(HERE, "../../../../.."),
		// Packaged bundle layout: Resources/rubato/engine/pi/rubato-features/media-tools/src/guide -> Resources/rubato/harness
		resolve(HERE, "../../../../../../harness"),
		resolve(HERE, "../../../../../../../harness"),
	];
	for (const candidate of candidates) {
		if (existsSync(join(candidate, "t3-integration")) || existsSync(join(candidate, "companion"))) {
			return candidate;
		}
	}
	return null;
}

// Ordered preference of fast, capable models when the caller doesn't pass an explicit model.
const PREFERRED_GUIDE_MODELS = [
	{ provider: "xai", model: "xai/grok-4.7" },
	{ provider: "openai-codex", model: "openai-codex/gpt-6-luna" },
	{ provider: "openai-codex", model: "openai-codex/gpt-6.2-sol" },
	{ provider: "anthropic", model: "anthropic/claude-haiku-5-5" },
	{ provider: "agy", model: "agy/gemini-4-argon" },
	{ provider: "google-vertex", model: "google-vertex/gemini-4-argon" },
	{ provider: "anthropic", model: "anthropic/claude-sonnet-5-5" },
];

function readDisabledGuideProviders(home) {
	const jsonc = join(home, ".rubato", "rubato.jsonc");
	const json = join(home, ".rubato", "rubato.json");
	const file = !existsSync(jsonc) && existsSync(json) ? json : jsonc;
	try {
		const raw = readFileSync(file, "utf8")
			.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("\"") ? m : ""))
			.replace(/,\s*([}\]])/g, "$1");
		const parsed = JSON.parse(raw);
		const list = parsed?.providers?.disabled;
		if (!Array.isArray(list)) return new Set();
		return new Set(
			list.filter((item) => typeof item === "string" && item.trim() !== "").map((item) => item.trim().toLowerCase()),
		);
	} catch {
		return new Set();
	}
}

export function resolveDefaultGuideModel(env = process.env) {
	const home = env.HOME ?? env.USERPROFILE ?? homedir();
	const disabled = readDisabledGuideProviders(home);
	const agentDir = env.RUBATO_PI_CODING_AGENT_DIR?.trim()
		|| env.PI_CODING_AGENT_DIR?.trim()
		|| join(home, ".rubato-pi", "agent");
	const authPath = join(agentDir, "auth.json");
	const connected = new Set();

	if (existsSync(authPath)) {
		try {
			const auth = JSON.parse(readFileSync(authPath, "utf8"));
			for (const [provider, cred] of Object.entries(auth || {})) {
				const id = provider.toLowerCase();
				if (!disabled.has(id) && cred && typeof cred === "object" && (cred.access || cred.key || cred.token || cred.refresh)) {
					connected.add(id);
				}
			}
		} catch { /* ignore */ }
	}
	const stateDir = env.RUBATO_T3_STATE_DIR?.trim()
		|| join(env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim() || join(home, ".rubato", "t3-home"), "userdata");
	const t3SettingsPath = join(stateDir, "settings.json");
	if (existsSync(t3SettingsPath)) {
		try {
			if (!disabled.has("agy") && primaryAgyInstance(parseAgySettings(readFileSync(t3SettingsPath, "utf8")))) {
				connected.add("agy");
			}
		} catch { /* ignore */ }
	}
	for (const candidate of PREFERRED_GUIDE_MODELS) {
		if (connected.has(candidate.provider)) return candidate.model;
	}
	return null;
}

export function buildGuideSystemPrompt({ guideDoc, platform = process.platform, home = homedir() } = {}) {
	const doc = guideDoc ?? (existsSync(GUIDE_DOC_PATH) ? readFileSync(GUIDE_DOC_PATH, "utf8") : "");
	const harnessRoot = resolveHarnessRoot();
	return [
		"You are Rubato Guide, an isolated read-only assistant answering questions about Rubato's features, settings, shortcuts, and troubleshooting.",
		"",
		"## Grounding & security",
		"- Answer from the canonical Rubato Guide below. When the user asks how to perform or automate a specific Rubato action without opening Settings (e.g., disabling a companion's heartbeat, creating a new companion, changing an avatar/icon, editing dream/title models, managing schedules, or changing effort/auto-compact), inspect the authoritative service module under the Harness root below (`t3-integration/src/`, `companion/`, `scheduler/`) or the user's live config files under `~/.rubato/` with read-only tools (`read`, `grep`, `find`) to return exact file paths, JSON keys, CLI commands, or local service actions.",
		"- Never print or echo secrets (API keys, OAuth tokens, passwords, private tokens). Report only whether a credential is present or missing.",
		"- If a feature does not exist or is unsupported on the user's OS (for example, Aside on Windows), state that plainly instead of guessing.",
		"- Reply in the same language as the user's question. Give exact Settings paths, config file paths, or CLI commands concisely.",
		"",
		`## Current environment`,
		`- OS: ${platform}`,
		`- Home: ${home}`,
		`- Canonical guide path: ${GUIDE_DOC_PATH}`,
		...(harnessRoot ? [`- Bundled harness root (read-only reference): ${harnessRoot}`] : []),
		"",
		"## Canonical Rubato Guide",
		doc,
	].join("\n");
}

export function runRubatoGuide(question, {
	model,
	thinking = "low",
	timeoutMs = DEFAULT_TIMEOUT_MS,
	env = process.env,
	signal,
} = {}) {
	return new Promise((resolvePromise) => {
		const trimmed = (question ?? "").trim();
		if (!trimmed) {
			resolvePromise({ ok: false, error: "A question about Rubato is required." });
			return;
		}
		const chosenModel = model || readGuideSettings({ env }).model || resolveDefaultGuideModel(env);
		const home = env.HOME ?? env.USERPROFILE ?? homedir();
		const workerEnv = { ...env };
		if (!workerEnv.PI_CODING_AGENT_DIR) {
			workerEnv.PI_CODING_AGENT_DIR = workerEnv.RUBATO_PI_CODING_AGENT_DIR?.trim() || join(home, ".rubato-pi", "agent");
		}
		if (!workerEnv.RUBATO_PI_CODING_AGENT_DIR) {
			workerEnv.RUBATO_PI_CODING_AGENT_DIR = workerEnv.PI_CODING_AGENT_DIR;
		}
		if (isAgyModelId(chosenModel)) {
			const harnessRoot = resolveHarnessRoot();
			void runAgyAcpTurn({
				model: chosenModel,
				thinking,
				systemPrompt: buildGuideSystemPrompt({ home }),
				message: trimmed,
				cwd: home,
				env: workerEnv,
				addDirs: [home, ...(harnessRoot ? [harnessRoot] : []), HERE],
				tools: "read-only",
				timeoutMs,
				signal,
				clientName: "rubato-guide",
			}).then((res) => {
				if (res.code === 0 && res.stdout.trim()) {
					resolvePromise({ ok: true, answer: res.stdout.trim(), model: chosenModel });
					return;
				}
				if (signal?.aborted) {
					resolvePromise({ ok: false, model: chosenModel, error: "rubato_guide aborted." });
					return;
				}
				if (res.code === 124) {
					resolvePromise({ ok: false, model: chosenModel, error: `rubato_guide timed out after ${Math.round(timeoutMs / 1000)}s.` });
					return;
				}
				resolvePromise({
					ok: false,
					model: chosenModel,
					error: res.error || res.stderr.trim() || `rubato_guide exited with code ${res.code ?? "null"}.`,
				});
			});
			return;
		}
		const piCli = resolvePiCliPath(env);
		if (!piCli) {
			resolvePromise({ ok: false, error: "Could not locate pi-coding-agent CLI for rubato_guide." });
			return;
		}
		if (process.versions?.electron) {
			workerEnv.ELECTRON_RUN_AS_NODE = "1";
		}

		const providerOverlay = resolveRubatoProviderOverlayPath();
		const args = [
			piCli,
			"--no-extensions",
			...(providerOverlay ? ["-e", providerOverlay] : []),
			"--no-skills",
			"--no-prompt-templates",
			"--no-session",
			"--tools", "read,grep,find",
			"--thinking", thinking,
			"--system-prompt", buildGuideSystemPrompt({ home }),
			"--model", chosenModel,
			"--mode", "json",
			"--print", trimmed,
		];

		const child = spawn(process.execPath, args, {
			env: workerEnv,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});

		let stdout = "";
		let stderr = "";
		let timedOut = false;

		child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
		child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });

		const stop = () => {
			if (!child.killed) {
				try { child.kill("SIGTERM"); } catch { /* ignore */ }
			}
		};
		const onAbort = () => stop();
		signal?.addEventListener?.("abort", onAbort, { once: true });

		const timer = setTimeout(() => {
			timedOut = true;
			stop();
		}, timeoutMs);
		timer.unref();

		child.once("error", (error) => {
			clearTimeout(timer);
			signal?.removeEventListener?.("abort", onAbort);
			resolvePromise({ ok: false, model: chosenModel, error: `Failed to start rubato_guide: ${error.message}` });
		});

		child.once("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener?.("abort", onAbort);
			if (timedOut) {
				resolvePromise({ ok: false, model: chosenModel, error: `rubato_guide timed out after ${Math.round(timeoutMs / 1000)}s.` });
				return;
			}
			const parsed = parsePiJsonOutput(stdout);
			if (code === 0 && parsed.answer) {
				resolvePromise({
					ok: true,
					answer: parsed.answer,
					model: chosenModel,
					turns: parsed.turns,
					usage: parsed.usage,
				});
				return;
			}
			resolvePromise({
				ok: false,
				model: chosenModel,
				error: parsed.error || stderr.trim().split(/\r?\n/).slice(-5).join("\n") || `rubato_guide exited with code ${code ?? "null"}.`,
			});
		});
	});
}
