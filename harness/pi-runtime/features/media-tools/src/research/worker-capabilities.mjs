import { accessSync, constants, statSync } from "node:fs";
import { findBridge } from "./gemini-task-config.mjs";
import path from "node:path";
import { detectBrowsers, readBrowserAgentSettings, VALID_THINKING_LEVELS } from "./browser-agent-config.mjs";
import { buildWorkerEnv, computerUseSupportedOnPlatform } from "./computer-use-config.mjs";

export const BROWSER_AGENT = "browser_agent";
export const COMPUTER_USE = "computer_use";
export const DEEP_RESEARCH = "deep_research";
export const GEMINI_TASK = "gemini_task";

function browser({ installed, ...options }) {
	const local = installed ?? detectBrowsers(options);
	const preferred = readBrowserAgentSettings(options).effectiveBackend;
	return local[preferred] ? preferred : local.ego ? "ego" : local.aside ? "aside" : null;
}

function desktop({ platform = process.platform, env = process.env }) {
	if (!computerUseSupportedOnPlatform(platform)) return null;
	const paths = buildWorkerEnv(env, platform);
	const win = platform === "win32";
	const dirs = paths.PATH ?? paths.Path ?? "";
	for (const dir of dirs.split(win ? ";" : ":").filter(Boolean)) {
		const binary = path.join(dir, win ? "cua-driver.exe" : "cua-driver");
		try {
			accessSync(binary, win ? constants.F_OK : constants.X_OK);
			if (statSync(binary).isFile()) return "cua";
		} catch { /* Not installed here. */ }
	}
	return null;
}

const text = (max = 2048) => value => typeof value === "string" && value.trim() && !value.includes("\0") && value.length <= max;
const oneOf = (...options) => value => options.includes(value);
const interactive = {
	prompt: text(32000), model: text(), tier: oneOf("main", "light"), effort: oneOf(...VALID_THINKING_LEVELS),
	continue_id: value => typeof value === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value),
};
const conversation = value => text()(value) && /^https:\/\/chatgpt\.com\/(?:g\/[\w-]+\/)?c\/[a-f\d-]{8,}\/?$/i.test(value);
const browserRequirement = "ego-browser or Aside";
export const workers = new Map([
	[BROWSER_AGENT, {
		probe: browser, needs: browserRequirement, resume: "ego", required: "prompt",
		fields: { ...interactive, account: text(), profile: text(), effort: oneOf(...VALID_THINKING_LEVELS, "ultrabrowse") },
		localOnly: { host: "A host override requires a local browser." },
	}],
	[COMPUTER_USE, {
		probe: desktop, needs: "cua-driver on macOS or Windows", resume: "cua", required: "prompt", fields: interactive,
	}],
	[DEEP_RESEARCH, {
		probe: browser, needs: browserRequirement, required: "question", files: { attachments: "many", files: "many", packet: "one" },
		recovery: (run, params) => ({ run, quality: params.quality ?? "pro" }),
		fields: {
			question: text(120000), quality: oneOf("pro", "xhigh"), artifact: value => typeof value === "boolean",
			thread: conversation, follow_up: conversation,
		},
	}],
	[GEMINI_TASK, {
		probe: ({ platform = process.platform, env }) => platform === "darwin" && findBridge(env) ? "gemini" : null,
		needs: "gemini-task-bridge on macOS", required: "prompt",
		fields: {
			prompt: text(32000), model: oneOf("carbon", "neon", "hydrogen"), title: text(), pair: text(),
			timeout: value => Number.isInteger(value) && value >= 30 && value <= 1800,
		},
		localOnly: { workspace: "Gemini.app cannot edit this local folder from another machine. Omit workspace for a prompt-only task." },
	}],
]);

export function workerCapabilities(options = {}) {
	const installed = options.installed ?? detectBrowsers(options);
	return Object.fromEntries(Array.from(workers, ([name, worker]) => [name, worker.probe({ ...options, installed })]));
}
