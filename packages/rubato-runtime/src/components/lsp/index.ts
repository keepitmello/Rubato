import { reportToolHookStatus } from "../../extension/tool-hook-status";
import type { PostEditDiagnosticsOutcome } from "@rubato/lsp-core/post-edit";
import type { ComponentContext, RubatoComponent, SenpiExtensionAPI } from "../../extension/types";
import {
	lsp_diagnostics,
	lsp_find_references,
	lsp_goto_definition,
	lsp_prepare_rename,
	lsp_rename,
	lsp_symbols,
} from "./adapter/descriptors.js";
import { getConfigNotices } from "./adapter/migration-notices.js";
import { callPackagedDaemonTool, clearPackagedDaemonToolClientCache } from "./daemon-tool-client.js";
import {
	appendPostEditDiagnostics,
	createLspPostEditSessionState,
	POST_EDIT_DIAGNOSTICS_WIDGET_KEY,
	shouldRunPostEditDiagnostics,
	syncPostEditDiagnosticsWidget,
	type DiagnosticsRunner,
	type LspPostEditSessionState,
	type ToolResultLike,
} from "./post-edit-diagnostics.js";

const LSP_TOOLS_ENABLED_FLAG = "rubato-runtime-lsp-tools-enabled";
const LSP_POST_EDIT_DIAGNOSTICS_ENABLED_FLAG = "rubato-runtime-lsp-post-edit-diagnostics-enabled";

type WidgetPlacement = "aboveEditor" | "belowEditor";

interface WidgetContext {
	readonly ui?: {
		setWidget?(key: string, content: readonly string[] | undefined, options?: { placement?: WidgetPlacement }): void;
	};
}

interface ToolResultHandlerResult {
	readonly content?: ToolResultLike["content"];
}

interface LspComponentOptions {
	readonly resolveCwd?: () => string;
	readonly postEdit?: {
		readonly runDiagnostics?: DiagnosticsRunner;
		readonly state?: LspPostEditSessionState;
	};
}

const DEFAULT_POST_EDIT_SESSION_STATE = createLspPostEditSessionState();

export { createLspPostEditSessionState };

export function createLspComponent(options: LspComponentOptions = {}): RubatoComponent {
	const resolveCwd = options.resolveCwd ?? (() => process.cwd());
	const postEditState = options.postEdit?.state ?? createLspPostEditSessionState();
	const runPostEditDiagnostics = options.postEdit?.runDiagnostics ?? ((filePath) => runLspDiagnosticsForPostEdit(filePath, resolveCwd()));
	return {
		name: "lsp",
		register(pi, ctx) {
			registerLspFlags(pi);
			if (ctx.config.getFlag(LSP_TOOLS_ENABLED_FLAG) === false) return;

			for (const notice of getConfigNotices(resolveCwd())) {
				ctx.logger.warn(
					"Rubato ignored project-local LSP commands; move custom commands to the user .pi config",
					notice,
				);
			}

			registerLspTools(pi, resolveCwd);

			if (ctx.config.getFlag(LSP_POST_EDIT_DIAGNOSTICS_ENABLED_FLAG) !== false) {
				pi.on("tool_result", (event, eventCtx) =>
					handlePostEditDiagnosticsToolResult(event, eventCtx, runPostEditDiagnostics, postEditState),
				);
				pi.on("session_start", (_event, eventCtx) => {
					postEditState.onSessionStart(sessionIdFromContext(eventCtx));
				});
				pi.on("session_compact", (_event, eventCtx) => {
					postEditState.reset(sessionIdFromContext(eventCtx));
				});
			}

			pi.on("session_shutdown", (_event, eventCtx) => {
				postEditState.delete(sessionIdFromContext(eventCtx));
				clearPackagedDaemonToolClientCache();
			});
		},
	};
}

function registerLspFlags(pi: SenpiExtensionAPI): void {
	pi.registerFlag(LSP_TOOLS_ENABLED_FLAG, {
		type: "boolean",
		default: true,
		description: "Enable Rubato LSP tools.",
	});
	pi.registerFlag(LSP_POST_EDIT_DIAGNOSTICS_ENABLED_FLAG, {
		type: "boolean",
		default: false,
		description: "Enable Rubato post-edit LSP diagnostics.",
	});
}

function registerLspTools(pi: SenpiExtensionAPI, resolveCwd: () => string): void {
	for (const tool of [
		lsp_diagnostics,
		lsp_goto_definition,
		lsp_find_references,
		lsp_symbols,
		lsp_prepare_rename,
		lsp_rename,
	]) {
		pi.registerTool(withPackagedDaemonRuntime(tool, resolveCwd));
	}
}

type LspTool = {
	readonly name: string;
	execute(
		toolCallId: string,
		rawParams: unknown,
		signal?: AbortSignal,
		onUpdate?: unknown,
		ctx?: unknown,
	): Promise<unknown>;
};

function withPackagedDaemonRuntime<TTool extends LspTool>(tool: TTool, resolveCwd: () => string): TTool {
	return {
		...tool,
		async execute(
			toolCallId: string,
			rawParams: unknown,
			signal?: AbortSignal,
			onUpdate?: unknown,
			ctx?: unknown,
		): Promise<unknown> {
			const args = isRecord(rawParams) ? rawParams : {};
			const cwd = isRecord(ctx) && typeof ctx.cwd === "string" ? ctx.cwd : resolveCwd();
			return callPackagedDaemonTool(tool.name, args, { cwd, ...(signal === undefined ? {} : { signal }) });
		},
	};
}

export async function handlePostEditDiagnosticsToolResult(
	event: unknown,
	ctx?: unknown,
	runDiagnostics: DiagnosticsRunner = runLspDiagnosticsForPostEdit,
	state: LspPostEditSessionState = DEFAULT_POST_EDIT_SESSION_STATE,
): Promise<ToolResultHandlerResult | undefined> {
	if (!isToolResultLike(event)) return undefined;
	if (shouldRunPostEditDiagnostics(event)) {
		reportToolHookStatus(ctx, "(Rubato) Checking LSP Diagnostics");
	}
	const result = await appendPostEditDiagnostics(event, runDiagnostics, state.getOrCreate(sessionIdFromContext(ctx)));
	syncPostEditDiagnosticsWidget((key, content, options) => {
		if (isWidgetContext(ctx)) {
			ctx.ui?.setWidget?.(key, content, options);
		}
	}, result);
	return result?.content ? { content: result.content } : undefined;
}

async function runLspDiagnosticsForPostEdit(filePath: string, cwd = process.cwd()): Promise<PostEditDiagnosticsOutcome> {
	const result = await callPackagedDaemonTool("lsp_diagnostics", { filePath, severity: "error" }, { cwd });
	return postEditOutcomeFromDaemonResult(result);
}

export function postEditOutcomeFromDaemonResult(result: {
	readonly content: readonly { readonly type: string; readonly text?: string }[];
	readonly isError?: boolean;
	readonly details?: unknown;
}): PostEditDiagnosticsOutcome {
	const text = result.content
		.filter((block): block is { readonly type: string; readonly text: string } => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n")
		.trim();
	const details = isRecord(result.details) ? result.details : undefined;
	const detailsError = typeof details?.["error"] === "string" ? details["error"].trim() : "";
	const message = text.length > 0 ? text : detailsError;

	const availability = missingDependencyAvailability(details);
	if (availability?.kind === "not_configured") {
		return { kind: "not_configured", extension: availability.extension };
	}
	if (availability?.kind === "not_installed") {
		return {
			kind: "not_installed",
			...(availability.serverId === undefined ? {} : { serverId: availability.serverId }),
			message: message.length > 0 ? message : "LSP server is not installed",
		};
	}

	const errorKind = typeof details?.["errorKind"] === "string" ? details["errorKind"] : undefined;
	if (errorKind === "freshness_timeout") {
		return {
			kind: "freshness_timeout",
			message: message.length > 0 ? message : "Timed out waiting for fresh diagnostics",
		};
	}
	if (errorKind === "missing_dependency") {
		return {
			kind: "not_installed",
			message: message.length > 0 ? message : "LSP server is not installed",
		};
	}
	if (errorKind !== undefined || result.isError === true) {
		return {
			kind: "error",
			message: message.length > 0 ? message : "LSP diagnostics failed",
		};
	}
	return text;
}

function missingDependencyAvailability(
	details: Record<string, unknown> | undefined,
):
	| { readonly kind: "not_configured"; readonly extension: string }
	| { readonly kind: "not_installed"; readonly serverId?: string }
	| undefined {
	if (details === undefined) return undefined;
	const availability = details["availability"];
	if (!isRecord(availability)) return undefined;
	if (availability["kind"] === "not_configured") {
		const extension = availability["extension"];
		return typeof extension === "string" && extension.length > 0 ? { kind: "not_configured", extension } : undefined;
	}
	if (availability["kind"] === "not_installed") {
		const serverId = availability["serverId"];
		return {
			kind: "not_installed",
			...(typeof serverId === "string" && serverId.length > 0 ? { serverId } : {}),
		};
	}
	return undefined;
}

function isToolResultLike(value: unknown): value is ToolResultLike {
	if (!isRecord(value)) return false;
	return (
		typeof value["toolCallId"] === "string" &&
		typeof value["toolName"] === "string" &&
		isRecord(value["input"]) &&
		Array.isArray(value["content"]) &&
		typeof value["isError"] === "boolean"
	);
}

function isWidgetContext(value: unknown): value is WidgetContext {
	return isRecord(value) && (value["ui"] === undefined || isRecord(value["ui"]));
}

function sessionIdFromContext(value: unknown): string | undefined {
	if (!isRecord(value)) return undefined;
	const sessionManager = value["sessionManager"];
	if (!isRecord(sessionManager)) return undefined;
	const getSessionId = sessionManager["getSessionId"];
	if (typeof getSessionId !== "function") return undefined;
	const sessionId: unknown = Reflect.apply(getSessionId, sessionManager, []);
	return typeof sessionId === "string" && sessionId.length > 0 ? sessionId : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
