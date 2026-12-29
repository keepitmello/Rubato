import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function findBridge(env = process.env) {
	const home = env.HOME || homedir();
	const candidates = [
		env.GEMINI_TASK_BRIDGE_BIN,
		...(env.PATH || "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, "gemini-task-bridge")),
		path.join(home, ".local", "bin", "gemini-task-bridge"),
	].filter(Boolean);
	for (const candidate of candidates) {
		try {
			accessSync(candidate, constants.X_OK);
			if (statSync(candidate).isFile()) return candidate;
		} catch { /* try next */ }
	}
	return null;
}
