import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function isHarnessDir(candidate) {
	return Boolean(candidate) && (existsSync(join(candidate, "t3-integration")) || existsSync(join(candidate, "companion")));
}

/**
 * Resolve the Rubato `harness/` directory from either:
 * - Dev checkout:    `<repo>/harness/pi-runtime/features/media-tools/src` -> `../../../..`
 * - Packaged bundle: `<bundle>/engine/pi/rubato-features/media-tools/src` -> `../../../../../harness`
 * - Deeper callers (e.g. `src/research` or `src/guide`): one level deeper in both layouts
 * - Optional explicit env: `RUBATO_HARNESS`
 */
export function resolveHarnessRoot(fromDir = HERE, env = process.env) {
	const candidates = [
		resolve(fromDir, "../../../.."),
		resolve(fromDir, "../../../../.."),
		resolve(fromDir, "../../../../../harness"),
		resolve(fromDir, "../../../../../../harness"),
		resolve(fromDir, "../../../../../../../harness"),
	];
	if (typeof env?.RUBATO_HARNESS === "string" && env.RUBATO_HARNESS.trim()) {
		candidates.push(resolve(env.RUBATO_HARNESS.trim()));
	}
	for (const candidate of candidates) {
		if (isHarnessDir(candidate)) return candidate;
	}
	return null;
}

export async function importHarnessModule(relativePath, { fromDir = HERE, env = process.env } = {}) {
	const root = resolveHarnessRoot(fromDir, env);
	if (!root) return null;
	const target = join(root, relativePath);
	if (!existsSync(target)) return null;
	return import(pathToFileURL(target).href);
}
