import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[tool-execution:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[tool-execution:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function patch(id, path, preimageSha256, apply) {
  return Object.freeze({ id, packageName: PACKAGE_NAME, version: PACKAGE_VERSION, path, preimageSha256, apply });
}

function patchTypesRuntime(source) {
  return replaceOnce(
    source,
    `export function isToolCallEventType(toolName, event) {
    return event.toolName === toolName;
}
//# sourceMappingURL=types.js.map`,
    `export function isToolCallEventType(toolName, event) {
    return event.toolName === toolName;
}
export class ExecuteToolError extends Error {
    code;
    toolName;
    activeToolNames;
    constructor(code, toolName, message, activeToolNames) {
        super(message);
        this.name = "ExecuteToolError";
        this.code = code;
        this.toolName = toolName;
        this.activeToolNames = activeToolNames;
    }
}
//# sourceMappingURL=types.js.map`,
    "types-runtime-error",
  );
}

function patchTypesDeclarations(source) {
  let next = replaceOnce(
    source,
    `    /** Register a custom command. */
    registerCommand(name: string, options: Omit<RegisteredCommand, "name" | "sourceInfo">): void;`,
    `    /** Register an owner that can activate a known inactive tool on demand. */
    registerLazyToolActivator(activator: LazyToolActivator): void;
    /** Execute a registered tool through Pi validation and middleware hooks. */
    executeTool(toolName: string, params: unknown, options?: ExecuteToolOptions): Promise<ExecuteToolResult>;
    /** Register a custom command. */
    registerCommand(name: string, options: Omit<RegisteredCommand, "name" | "sourceInfo">): void;`,
    "api-methods",
  );
  next = replaceOnce(
    next,
    `export type GetActiveToolsHandler = () => string[];`,
    `export interface ExecuteToolOptions {
    signal?: AbortSignal;
    onUpdate?: AgentToolUpdateCallback;
    activateInactiveTool?: boolean;
    /** Preserve a provider-owned call id when execution is bridged mid-stream. */
    toolCallId?: string;
}
export type ExecuteToolResult = AgentToolResult & { readonly isError: boolean };
export type ExecuteToolErrorCode = "unknown_tool" | "inactive_tool" | "invalid_params" | "blocked";
export declare class ExecuteToolError extends Error {
    readonly code: ExecuteToolErrorCode;
    readonly toolName: string;
    readonly activeToolNames: string[];
    constructor(code: ExecuteToolErrorCode, toolName: string, message: string, activeToolNames: string[]);
}
export type ExecuteToolHandler = (toolName: string, params: unknown, options?: ExecuteToolOptions) => Promise<ExecuteToolResult>;
export type LazyToolActivator = (toolName: string) => boolean;
export type RegisterLazyToolActivatorHandler = (activator: LazyToolActivator) => void;
export type GetActiveToolsHandler = () => string[];`,
    "handler-types",
  );
  next = replaceOnce(
    next,
    `    /** Throws when this extension instance is stale after runtime replacement. */`,
    `    /** Activators registered before AgentSession binds this runtime. */
    pendingLazyToolActivators: LazyToolActivator[];
    /** Register immediately after bind, or queue before bind. */
    registerLazyToolActivator: RegisterLazyToolActivatorHandler;
    /** Throws when this extension instance is stale after runtime replacement. */`,
    "runtime-state",
  );
  next = replaceOnce(
    next,
    `    setLabel: SetLabelHandler;
    getActiveTools: GetActiveToolsHandler;`,
    `    setLabel: SetLabelHandler;
    executeTool: ExecuteToolHandler;
    getActiveTools: GetActiveToolsHandler;`,
    "actions",
  );
  return next;
}

function patchLoader(source) {
  let next = replaceOnce(
    source,
    `        setLabel: notInitialized,
        getActiveTools: notInitialized,`,
    `        setLabel: notInitialized,
        executeTool: () => Promise.reject(new Error("Extension runtime not initialized")),
        getActiveTools: notInitialized,`,
    "runtime-execute",
  );
  next = replaceOnce(
    next,
    `        pendingNativeProviderRegistrations: [],
`,
    `        pendingNativeProviderRegistrations: [],
        pendingLazyToolActivators: [],
        registerLazyToolActivator: (activator) => runtime.pendingLazyToolActivators.push(activator),
`,
    "runtime-lazy",
  );
  next = replaceOnce(
    next,
    `        registerTool(tool) {
            assertActive();
            if (typeof tool.parameters !== "object" || tool.parameters === null || Array.isArray(tool.parameters)) {
                throw new Error(\`Tool "\${tool.name}" registered by extension "\${extension.path}" must define an object parameter schema.\`);
            }
            extension.tools.set(tool.name, {
                definition: tool,
                sourceInfo: extension.sourceInfo,
            });
            runtime.refreshTools();
        },
        registerCommand(name, options) {`,
    `        registerTool(tool) {
            assertActive();
            if (typeof tool.parameters !== "object" || tool.parameters === null || Array.isArray(tool.parameters)) {
                throw new Error(\`Tool "\${tool.name}" registered by extension "\${extension.path}" must define an object parameter schema.\`);
            }
            extension.tools.set(tool.name, {
                definition: tool,
                sourceInfo: extension.sourceInfo,
            });
            runtime.refreshTools();
        },
        registerLazyToolActivator(activator) {
            assertActive();
            runtime.registerLazyToolActivator(activator);
        },
        registerCommand(name, options) {`,
    "api-lazy",
  );
  return replaceOnce(
    next,
    `        getActiveTools() {
            assertActive();
            return runtime.getActiveTools();
        },`,
    `        executeTool(toolName, params, options) {
            assertActive();
            return runtime.executeTool(toolName, params, options);
        },
        getActiveTools() {
            assertActive();
            return runtime.getActiveTools();
        },`,
    "api-execute",
  );
}

function patchRunner(source) {
  return replaceOnce(
    source,
    `        this.runtime.setLabel = actions.setLabel;
        this.runtime.getActiveTools = actions.getActiveTools;`,
    `        this.runtime.setLabel = actions.setLabel;
        this.runtime.executeTool = actions.executeTool;
        this.runtime.registerLazyToolActivator = actions.registerLazyToolActivator;
        for (const activator of this.runtime.pendingLazyToolActivators) {
            actions.registerLazyToolActivator(activator);
        }
        this.runtime.pendingLazyToolActivators = [];
        this.runtime.getActiveTools = actions.getActiveTools;`,
    "bind-actions",
  );
}

function patchAgentSession(source) {
  let next = replaceOnce(
    source,
    `import { contentText, getCurrentSystemMessage, getCurrentTools, retryDelayMs } from "@earendil-works/pi-ai";`,
    `import { contentText, getCurrentSystemMessage, getCurrentTools, retryDelayMs, validateToolArguments } from "@earendil-works/pi-ai";`,
    "validation-import",
  );
  next = replaceOnce(
    next,
    `import { ExtensionRunner, wrapRegisteredTools, } from "./extensions/index.js";`,
    `import { ExecuteToolError, ExtensionRunner, wrapRegisteredTools, } from "./extensions/index.js";
import { activateInactiveTool, executeRegisteredTool } from "../../../../../rubato-features/tool-execution/runtime.mjs";`,
    "runtime-import",
  );
  next = replaceOnce(
    next,
    `    _installAgentToolHooks() {
        this.agent.beforeToolCall = (context) => this._beforeToolCall(context);`,
    `    _installAgentToolHooks() {
        // A model call to a registered but inactive tool activates it like tool_search would.
        this.agent.resolveInactiveTool = (toolName) => activateInactiveTool(this, toolName);
        this.agent.beforeToolCall = (context) => this._beforeToolCall(context);`,
    "resolve-inactive-hook",
  );
  next = replaceOnce(
    next,
    `    _toolRegistry = new Map();
`,
    `    _toolRegistry = new Map();
    _lazyToolActivators = [];
`,
    "activator-field",
  );
  next = replaceOnce(
    next,
    `    getToolDefinition(name) {
        return this._toolDefinitions.get(name)?.definition;
    }
    /**
     * Set active tools by name.`,
    `    getToolDefinition(name) {
        return this._toolDefinitions.get(name)?.definition;
    }
    /** Execute one registered tool through normal validation and middleware. */
    async executeTool(toolName, params, options) {
        return executeRegisteredTool(this, toolName, params, options, { validateToolArguments, ExecuteToolError });
    }
    /**
     * Set active tools by name.`,
    "execute-method",
  );
  next = replaceOnce(
    next,
    `            setLabel: (entryId, label) => {
                this.sessionManager.appendLabelChange(entryId, label);
            },
            getActiveTools: () => this.getActiveToolNames(),`,
    `            setLabel: (entryId, label) => {
                this.sessionManager.appendLabelChange(entryId, label);
            },
            executeTool: (toolName, params, options) => this.executeTool(toolName, params, options),
            registerLazyToolActivator: (activator) => this._lazyToolActivators.push(activator),
            getActiveTools: () => this.getActiveToolNames(),`,
    "bind-actions",
  );
  next = replaceOnce(
    next,
    `    _applyToolLoadout(toolNames) {
`,
    `    _applyToolLoadout(toolNames) {
        // 1.0: every loadout (setActiveToolsByName, transcript restore, the
        // per-request prompt/tool loadout) funnels through here.
        // apply_patch is the model-facing editor; keep edit/write registered
        // for exec-bridge, but never put them on the request. Only where
        // apply_patch exists: senpi ships it, the stock engine does not, and
        // dropping edit/write there left the model with no way to write a file
        // at all.
        if (this._toolRegistry.has("apply_patch"))
            toolNames = toolNames.filter((name) => name !== "edit" && name !== "write");
`,
    "single-editor",
  );
  return replaceOnce(
    next,
    `    _buildRuntime(options) {
        const autoResizeImages`,
    `    _buildRuntime(options) {
        this._lazyToolActivators = [];
        const autoResizeImages`,
    "runtime-reset",
  );
}

const CORE_PACKAGE_NAME = "@earendil-works/pi-agent-core";

function corePatch(id, path, preimageSha256, apply) {
  return Object.freeze({ id, packageName: CORE_PACKAGE_NAME, version: PACKAGE_VERSION, path, preimageSha256, apply });
}

// Stock looks a model's tool call up only among active tools and answers "Tool X not found"
// otherwise, even for a registered tool the model knew by name. Ask the session once.
// Also isolate tool.prepareArguments from the assistant message's recorded toolCall.arguments
// object so an in-place argument normalizer cannot rewrite history and bust prompt caches.
function patchAgentLoop(source) {
  let next = replaceOnce(
    source,
    `function prepareToolCallArguments(tool, toolCall) {
    if (!tool.prepareArguments) {
        return toolCall;
    }
    const preparedArguments = tool.prepareArguments(toolCall.arguments);`,
    `function cloneToolArguments(rawArgs) {
    if (rawArgs === null || typeof rawArgs !== "object") {
        return rawArgs;
    }
    try {
        return structuredClone(rawArgs);
    }
    catch {
        return rawArgs;
    }
}
function prepareToolCallArguments(tool, toolCall) {
    if (!tool.prepareArguments) {
        return toolCall;
    }
    const preparedArguments = tool.prepareArguments(cloneToolArguments(toolCall.arguments));`,
    "clone-prepare-arguments",
  );
  return replaceOnce(
    next,
    `    const tool = tools.find((t) => t.name === toolCall.name);
    if (!tool) {`,
    `    let tool = tools.find((t) => t.name === toolCall.name);
    if (!tool && config.resolveInactiveTool) {
        tool = await config.resolveInactiveTool(toolCall.name);
    }
    if (!tool) {`,
    "resolve-inactive-tool",
  );
}

function patchAgent(source) {
  return replaceOnce(
    source,
    `            beforeToolCall: this.beforeToolCall,
            afterToolCall: this.afterToolCall,`,
    `            beforeToolCall: this.beforeToolCall,
            afterToolCall: this.afterToolCall,
            resolveInactiveTool: this.resolveInactiveTool,`,
    "loop-config",
  );
}

function patchAgentSessionDeclarations(source) {
  let next = replaceOnce(
    source,
    `    private _toolRegistry;
`,
    `    private _toolRegistry;
    private _lazyToolActivators;
`,
    "field",
  );
  return replaceOnce(
    next,
    `    getToolDefinition(name: string): ToolDefinition | undefined;
    /**
     * Set active tools by name.`,
    `    getToolDefinition(name: string): ToolDefinition | undefined;
    /** Execute one registered tool through normal validation and middleware. */
    executeTool(toolName: string, params: unknown, options?: import("./extensions/types.js").ExecuteToolOptions): Promise<import("./extensions/types.js").ExecuteToolResult>;
    /**
     * Set active tools by name.`,
    "method",
  );
}

function patchExtensionRuntimeIndex(source) {
  return replaceOnce(
    source,
    `export { defineTool, isBashToolResult,`,
    `export { ExecuteToolError, defineTool, isBashToolResult,`,
    "runtime-export",
  );
}

function patchExtensionTypesIndex(source) {
  let next = replaceOnce(
    source,
    `export { defineTool, isBashToolResult,`,
    `export { ExecuteToolError, defineTool, isBashToolResult,`,
    "value-export",
  );
  return replaceOnce(
    next,
    `export type { AfterProviderResponseEvent,`,
    `export type { ExecuteToolErrorCode, ExecuteToolHandler, ExecuteToolOptions, ExecuteToolResult, LazyToolActivator, RegisterLazyToolActivatorHandler, AfterProviderResponseEvent,`,
    "type-export",
  );
}

function patchRootRuntimeIndex(source) {
  return replaceOnce(
    source,
    `export { createExtensionRuntime, defineTool,`,
    `export { createExtensionRuntime, ExecuteToolError, defineTool,`,
    "runtime-export",
  );
}

function patchRootTypesIndex(source) {
  let next = replaceOnce(
    source,
    `export { createExtensionRuntime, defineTool,`,
    `export { createExtensionRuntime, ExecuteToolError, defineTool,`,
    "value-export",
  );
  return replaceOnce(
    next,
    `export type { AfterProviderResponseEvent, AgentActivityOutcome,`,
    `export type { ExecuteToolErrorCode, ExecuteToolHandler, ExecuteToolOptions, ExecuteToolResult, LazyToolActivator, RegisterLazyToolActivatorHandler } from "./core/extensions/index.ts";
export type { AfterProviderResponseEvent, AgentActivityOutcome,`,
    "type-export",
  );
}

export const files = Object.freeze([
  Object.freeze({
    target: "runtime",
    version: PACKAGE_VERSION,
    path: "rubato-features/tool-execution/runtime.mjs",
    sourcePath: fileURLToPath(new URL("./runtime.mjs", import.meta.url)),
  }),
  Object.freeze({
    target: "runtime",
    version: PACKAGE_VERSION,
    path: "rubato-features/tool-execution/THIRD_PARTY_NOTICES.md",
    sourcePath: fileURLToPath(new URL("./THIRD_PARTY_NOTICES.md", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  patch("tool-execution:core/extensions/types.js", "dist/core/extensions/types.js", "447039081a7808371e07d85bacc719a11eea7b66f291b9949de33ef952a809fc", patchTypesRuntime),
  patch("tool-execution:core/extensions/types.d.ts", "dist/core/extensions/types.d.ts", "958b9595c7555235c5714db02291fe18f1c415754077e240aebd55799fd79f29", patchTypesDeclarations),
  patch("tool-execution:core/extensions/loader.js", "dist/core/extensions/loader.js", "2e70ac3372a837139221b994a99e8430e5ef36efc3dc3b8d21de1fe186bbc461", patchLoader),
  patch("tool-execution:core/extensions/runner.js", "dist/core/extensions/runner.js", "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b", patchRunner),
  patch("tool-execution:core/agent-session.js", "dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSession),
  patch("tool-execution:core/agent-session.d.ts", "dist/core/agent-session.d.ts", "c3827999764710ba9df198ec3de41c1e9224c22ef3213a167659b3bd0a8cc19b", patchAgentSessionDeclarations),
  patch("tool-execution:core/extensions/index.js", "dist/core/extensions/index.js", "9a99fd14edb60079a3c604d6045cbad7d461c3ba1ce88331f5d549372f14c46d", patchExtensionRuntimeIndex),
  patch("tool-execution:core/extensions/index.d.ts", "dist/core/extensions/index.d.ts", "363657fd6f521b06a5dce8d814f382a489fd8eb3d9d879525c6d9847b1479425", patchExtensionTypesIndex),
  patch("tool-execution:index.js", "dist/index.js", "f3613e52d6c59b3dab0cce11218b30c2a798596bb118f223e50aa7525d857d32", patchRootRuntimeIndex),
  corePatch("tool-execution:agent-loop.js", "dist/agent-loop.js", "804c6b15e67f265cb1fe5f09b4e0c7a3fd502e3e5f086ae0378ca6864436b75e", patchAgentLoop),
  corePatch("tool-execution:agent.js", "dist/agent.js", "f45ae001e2b14fced8ae151f0a00303b5fbdb5fc4b25418d45de6a5546f48a8c", patchAgent),
  patch("tool-execution:index.d.ts", "dist/index.d.ts", "c11e0b9866c25beca811d37691f5c764a98433ed179ced530f6542295bf6ff58", patchRootTypesIndex),
]);

export const toolExecutionFeature = Object.freeze({ id: "tool-execution", files, patches });
