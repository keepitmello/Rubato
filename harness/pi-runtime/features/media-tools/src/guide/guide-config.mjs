import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function guideConfigPath(env = process.env) {
	return env.RUBATO_GUIDE_CONFIG
		?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "guide.json");
}

export function readGuideSettings({ configPath, env = process.env } = {}) {
	const resolvedPath = configPath ?? guideConfigPath(env);
	let parsed = null;
	let configError = null;
	try {
		const raw = readFileSync(resolvedPath, "utf8");
		const json = JSON.parse(raw);
		if (json && typeof json === "object" && !Array.isArray(json)) parsed = json;
		else configError = "invalid";
	} catch (error) {
		if (error?.code !== "ENOENT") configError = error instanceof SyntaxError ? "invalid" : "unreadable";
	}
	const model = typeof parsed?.model === "string" && parsed.model.trim() ? parsed.model.trim() : null;
	return { model, configPath: resolvedPath, configError };
}

export function writeGuideSettings(patch, { configPath, env = process.env } = {}) {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
		throw new Error("Guide settings patch must be an object.");
	}
	const resolvedPath = configPath ?? guideConfigPath(env);
	const model = patch.model === null || patch.model === "" || patch.model === "auto"
		? null
		: typeof patch.model === "string" && patch.model.trim()
			? patch.model.trim()
			: (() => { throw new Error("Guide model must be a provider/model string or null."); })();
	mkdirSync(dirname(resolvedPath), { recursive: true, mode: 0o700 });
	const tmp = `${resolvedPath}.${randomUUID()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify({ model }, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, resolvedPath);
	return readGuideSettings({ configPath: resolvedPath, env });
}
