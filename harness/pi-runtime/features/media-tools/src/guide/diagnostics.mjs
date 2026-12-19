import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { importHarnessModule, resolveHarnessRoot } from "../harness-root.mjs";

export const GUIDE_DOC_PATH = fileURLToPath(new URL("./rubato-guide.md", import.meta.url));

// Only service status, never the memory owner's private self/user documents.
export const GUIDE_VIEWS = {
	auth: ["anthropic", "openai-codex", "antigravity-acp"],
	memory: ["search-config", "status"],
	app: ["version", "restart-status", "update-status"],
};

export function guideSkillPaths(env) {
	const root = resolveHarnessRoot(undefined, env);
	return [GUIDE_DOC_PATH, ...(root ? [join(root, "skills/rubato-onboarding/SKILL.md")] : [])];
}

function canonicalPath(file) {
	try { return realpathSync(file); } catch { return undefined; }
}

export async function guideControl(env) {
	const api = await importHarnessModule("scripts/control/index.mjs", { env });
	if (!api?.control || !api?.catalog) throw new Error("Rubato control is unavailable.");
	return api;
}

// Only the control facade may read local state. Never pass through a model-supplied
// path, operation, options object or arbitrary domain input (including under show).
export async function inspectGuide(request, api, opts) {
	const denied = { error: "Use doctor, show a catalog domain, or request a skill by name." };
	if (!request || typeof request !== "object" || Array.isArray(request)) return denied;
	const { action, domain, name, view } = request;
	if (Object.keys(request).some((key) => !["action", "domain", "name", "view"].includes(key))) return denied;
	let query;
	if (action === "doctor" && domain === undefined && name === undefined && view === undefined) {
		query = { action };
	} else if (action === "show" && typeof domain === "string" && Object.hasOwn(api.catalog(), domain)) {
		query = { action, domain };
		if (view !== undefined) {
			if (name !== undefined || !Object.hasOwn(GUIDE_VIEWS, domain) || !GUIDE_VIEWS[domain].includes(view)) return denied;
			query.input = domain === "auth" ? { tool: view } : { view };
		} else if (name !== undefined) {
			if (domain !== "skills" || typeof name !== "string" || !/^[\w-]+$/.test(name)) return denied;
			query.input = { name };
		}
	} else return denied;
	try {
		const result = await api.control(query, opts);
		if (domain !== "skills") return result;
		// Don't let an explicit skill lookup reintroduce hidden skills or file paths.
		if (name !== undefined) {
			if (result.values?.disableModelInvocation !== false) return denied;
			return { name, text: result.values.text };
		}
		return result.values.filter((skill) => skill.disableModelInvocation === false)
			.map(({ name, description }) => ({ name, description }));
	} catch {
		return { error: "Live status unavailable. Do not infer the current value." };
	}
}

// Loaded explicitly in the isolated Pi process, not the caller's extension set.
export default function guideDiagnostics(pi) {
	// Pi's default skill section expects read or bash. Publish only metadata
	// loaded from these exact bundle paths, never user skills with matching names.
	pi.on("before_agent_start", ({ systemPromptOptions: options }) => {
		// Pi deduplicates symlinks. A bundled skill may be loaded via ~/.agents.
		const paths = new Set(guideSkillPaths(process.env).map(canonicalPath).filter(Boolean));
		const bundled = options.skills.filter((skill) => !skill.disableModelInvocation && paths.has(canonicalPath(skill.filePath)));
		options.skills = [];
		options.sections.guide_skills = JSON.stringify(bundled.map(({ name, description }) => ({ name, description })));
	});
	pi.registerTool({
		name: "rubato_control",
		label: "Inspect Rubato",
		description: "Read live health (doctor), current values and choices (show + domain), or a skill (show + skills + name).",
		parameters: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["show", "doctor"] },
				domain: { type: "string" },
				name: { type: "string" },
				view: { type: "string", enum: Object.values(GUIDE_VIEWS).flat() },
			},
			required: ["action"],
			additionalProperties: false,
		},
		async execute(_id, params, signal) {
			const result = await inspectGuide(params, await guideControl(process.env), { signal });
			return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
		},
	});
}
