import type { ExtensionContext } from "../host-sdk.ts";
import type { AgentExecuteTool } from "../bridges/agent-bridge.ts";
import type { EvalSchemaToolInfo } from "../bridges/schema-bridge.ts";
import type { CompletionRequest, CompletionResult } from "../completion/handler.ts";
import {
	type CodemodeSettings,
	loadCodemodeSettings,
	type ResolvedCodemodeSettings,
	resolveEnabledLanguages,
} from "../config/settings.ts";
import {
	createInterpreterDetector,
	getInterpreterAvailability,
	type InterpreterAvailability,
} from "../interpreters/detect.ts";
import { resolveSessionArtifactsDir } from "../output/streaming-output.ts";
import type { EnabledEvalLanguages, EvalLanguage, EvalRuntimes } from "../tool/types.ts";
import { jsRuntimeInfo, runtimesFromAvailability } from "./runtime-info.ts";
import {
	type CodemodeSessionManager,
	type CreateCodemodeSessionManagerOptions,
	createCodemodeSessionManager,
} from "./session-manager.ts";

export interface CodemodeRuntimeAPI {
	readonly executeTool: AgentExecuteTool;
	getActiveTools(): string[];
	getAllTools(): readonly EvalSchemaToolInfo[];
}

export interface RuntimeFactoryOptions {
	readonly createSessionManager?: (
		options: CreateCodemodeSessionManagerOptions,
	) => CodemodeSessionManager | Promise<CodemodeSessionManager>;
}

export type SessionRuntime = {
	readonly sessionId: string;
	readonly sessionFile: string | undefined;
	readonly cwd: string;
	readonly parallelPoolWidth: number;
	readonly manager: CodemodeSessionManager;
	readonly enabledLanguages: EnabledEvalLanguages;
	readonly runtimes: EvalRuntimes;
	readonly settings: ResolvedCodemodeSettings;
	readonly artifactsDir: string;
	readonly executeTool: AgentExecuteTool;
	readonly spawns: boolean;
};

export async function createRuntime(
	pi: CodemodeRuntimeAPI,
	ctx: ExtensionContext,
	event: unknown,
	complete: (request: CompletionRequest, ctx: ExtensionContext) => Promise<CompletionResult>,
	options: RuntimeFactoryOptions,
): Promise<SessionRuntime> {
	const loaded = await loadCodemodeSettings({ cwd: ctx.cwd });
	const settings: ResolvedCodemodeSettings = {
		...loaded.settings,
		languages: resolveEnabledLanguages(loaded.settings),
	};
	const availability = await getInterpreterAvailability(settings, createInterpreterDetector());
	const enabledLanguages = enabledLanguagesFrom(settings, availability);
	const sessionFile = sessionFileFromContext(ctx);
	const artifacts = resolveSessionArtifactsDir(ctx.sessionManager.getSessionFile());
	const activeTools = new Set(pi.getActiveTools());
	const executeTool = createExecuteTool(pi, activeTools);
	const create = options.createSessionManager ?? createCodemodeSessionManager;
	const sessionId = sessionIdFrom(event);
	const configuredPoolWidth = settings.parallelPoolWidth;
	const parallelPoolWidth = Number.isFinite(configuredPoolWidth) ? Math.max(1, Math.trunc(configuredPoolWidth)) : 1;
	const manager = await create({
		sessionId,
		cwd: ctx.cwd,
		settings,
		availability,
		artifactsDir: artifacts.dir,
		executeTool,
		listTools: () => pi.getAllTools(),
		complete,
	});
	return {
		sessionId,
		sessionFile,
		cwd: ctx.cwd,
		parallelPoolWidth,
		manager,
		enabledLanguages,
		runtimes: runtimesFromAvailability(availability, jsRuntimeInfo()),
		settings,
		artifactsDir: artifacts.dir,
		executeTool,
		spawns: activeTools.has(settings.taskTools.task),
	};
}

function supportsExitWait(pi: CodemodeRuntimeAPI): boolean {
	// A session may use stock bash instead of the PTY extension.
	const schema = pi.getAllTools().find((tool) => tool.name === "bash")?.parameters;
	return !!schema && typeof schema === "object" && "properties" in schema && !!schema.properties &&
		typeof schema.properties === "object" && "wait_for_exit" in schema.properties;
}

export function createExecuteTool(pi: CodemodeRuntimeAPI, activeTools?: ReadonlySet<string>): AgentExecuteTool {
	// A cell names tools directly and cannot run tool_search first, so eval opts in to
	// lazy activation. Eligibility still belongs to the extension that registered the tool.
	const executeTool: AgentExecuteTool = async (toolName, params, executeOptions) => {
		// Only the outer cell may auto-detach. A foreground shell promise must resolve
		// to the exit result, not a successful launch followed by a second wake.
		const foreground = toolName === "bash" && params !== null && typeof params === "object" &&
			!Array.isArray(params) && !("run_in_background" in params && params.run_in_background === true);
		const args = foreground && supportsExitWait(pi) ? { ...params, wait_for_exit: true } : params;
		const result = await pi.executeTool(toolName, args, { ...executeOptions, activateInactiveTool: true });
		// Fail closed if a different terminal implementation still handed back a handle.
		const details = result.details;
		if (foreground && details && typeof details === "object" &&
			(("auto_detached" in details && details.auto_detached === true) ||
				("status" in details && details.status === "running"))) {
			return { ...result, isError: true };
		}
		return result;
	};
	return Object.assign(executeTool, {
		isToolAvailable: (name: string): boolean => activeTools?.has(name) ?? pi.getActiveTools().includes(name),
	});
}

function sessionIdFrom(event: unknown): string {
	return sessionIdFromEvent(event) ?? crypto.randomUUID();
}

export function sessionIdFromEvent(event: unknown): string | undefined {
	if (typeof event === "object" && event !== null && "sessionId" in event && typeof event.sessionId === "string") {
		return event.sessionId;
	}
	return undefined;
}

export function sessionFileFromContext(ctx: { sessionManager?: { getSessionFile?: () => string } } | undefined): string | undefined {
	const file = ctx?.sessionManager?.getSessionFile?.();
	return typeof file === "string" && file.length > 0 ? file : undefined;
}

/** True when session_start is re-entering the already-running chat, not a new one. */
export function isSameCodemodeSession(
	current: { readonly sessionFile?: string; readonly sessionId: string } | undefined,
	incoming: { readonly sessionFile?: string; readonly sessionId?: string },
): boolean {
	if (current === undefined) return false;
	if (current.sessionFile && incoming.sessionFile) return current.sessionFile === incoming.sessionFile;
	return incoming.sessionId !== undefined && incoming.sessionId === current.sessionId;
}

export function enabledLanguagesFrom(
	settings: CodemodeSettings,
	availability: InterpreterAvailability,
): Record<EvalLanguage, boolean> {
	return {
		py: settings.languages.py && availability.py.detected.ok,
		js: settings.languages.js && availability.js.detected.ok,
		rb: settings.languages.rb && availability.rb.detected.ok,
		jl: settings.languages.jl && availability.jl.detected.ok,
	};
}
