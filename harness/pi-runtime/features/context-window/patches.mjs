import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[context-window:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[context-window:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) {
    throw new Error(`[context-window:${label}] expected pristine feature seam`);
  }
}

function patch(path, preimageSha256, apply, packageName = PACKAGE_NAME) {
  return Object.freeze({
    id: `context-window:${path}`,
    packageName,
    version: PACKAGE_VERSION,
    path,
    preimageSha256,
    apply,
  });
}

function patchAgentSessionRuntime(source) {
  const importLine = 'import { assertTransitionCommit } from "../rubato-features/context-notes/src/context-notes/engine-gate.mjs";';
  unpatched(source, importLine, "agent-session-runtime");
  let next = replaceOnce(
    source,
    'import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.js";',
    `import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.js";\n${importLine}`,
    "session-import",
  );
  next = replaceOnce(
    next,
    `    _resolveIdleWait;
    /** Tracks pending steering messages for UI display. Removed when delivered. */`,
    `    _resolveIdleWait;
    _messageRevision = 0;
    _messageRevisionLeaf;
    _messageRevisionLength = -1;
    _messageRevisionTail;
    /** Tracks pending steering messages for UI display. Removed when delivered. */`,
    "revision-state",
  );
  next = replaceOnce(
    next,
    `    _resolveIdleWaitIfIdle() {
        if (!this.isIdle || !this._resolveIdleWait) {
            return;
        }
        const resolve = this._resolveIdleWait;
        this._idleWaitPromise = undefined;
        this._resolveIdleWait = undefined;
        resolve();
    }
    async _emitAgentSettled() {`,
    `    _resolveIdleWaitIfIdle() {
        if (!this.isIdle || !this._resolveIdleWait) {
            return;
        }
        const resolve = this._resolveIdleWait;
        this._idleWaitPromise = undefined;
        this._resolveIdleWait = undefined;
        resolve();
    }
    /**
     * Return a monotonic token for the current persisted leaf and live message tail.
     * The lazy observation also catches direct SessionManager writes by extensions.
     */
    getMessageRevision() {
        const messages = this.agent.state.messages;
        const leaf = this.sessionManager.getLeafId();
        const length = messages.length;
        const tail = messages[length - 1];
        if (leaf !== this._messageRevisionLeaf ||
            length !== this._messageRevisionLength ||
            tail !== this._messageRevisionTail) {
            this._messageRevision++;
            this._messageRevisionLeaf = leaf;
            this._messageRevisionLength = length;
            this._messageRevisionTail = tail;
        }
        return this._messageRevision;
    }
    async _emitAgentSettled() {`,
    "revision-api",
  );
  // The next-turn live-window swap (notesTurnMessages) was deleted in the 1.0.1 migration:
  // since 0.87 every provider request is rebuilt from SessionManager.buildSessionProjection()
  // (prepareRequest), so a committed window reaches the next request without it.
  // context-window.test.mjs pins that on the immediate provider turn.
  next = replaceOnce(
    next,
    `    /** Generate Pi's built-in compaction summary for manual and automatic compaction. */
    async _runDefaultCompaction(preparation, model, customInstructions, signal, reason) {`,
    `    /**
     * Commit a controller-prepared context window without a summarizer/provider call.
     * No callback or await occurs between the final revision/leaf check and the
     * persisted append plus live-state replacement.
     */
    async applyCompaction(precomputed, options = { reason: "extension" }) {
        const reason = options.reason ?? "extension";
        const signal = options.signal;
        const expectedRevision = options.expectedRevision;
        const isStale = () => signal?.aborted === true ||
            (expectedRevision !== undefined && expectedRevision !== this.getMessageRevision());
        if (isStale()) {
            return { applied: false, reason: "stale" };
        }
        if (this.isCompacting) {
            return { applied: false, reason: "rejected" };
        }
        try {
            assertTransitionCommit({ precomputed, controller: signal ? { signal } : undefined }, this.sessionManager);
        }
        catch {
            return { applied: false, reason: signal?.aborted ? "stale" : "rejected" };
        }
        const controller = new AbortController();
        const abortController = () => controller.abort();
        signal?.addEventListener("abort", abortController, { once: true });
        this._compactionAbortController = controller;
        let committed = false;
        let started = false;
        try {
            if (isStale() || controller.signal.aborted) {
                return { applied: false, reason: "stale" };
            }
            try {
                assertTransitionCommit({ precomputed, controller }, this.sessionManager);
            }
            catch {
                return { applied: false, reason: controller.signal.aborted ? "stale" : "rejected" };
            }
            const compactionEntryId = this.sessionManager.appendCompaction(
                precomputed.summary,
                precomputed.firstKeptEntryId,
                precomputed.tokensBefore,
                precomputed.details,
                true,
                precomputed.usage,
            );
            committed = true;
            const compactionEntry = this.sessionManager.getEntry(compactionEntryId);
            if (compactionEntry?.type !== "compaction") {
                throw new Error("Compaction entry was not saved");
            }
            // 0.87: the SessionManager projection is what every request carries. Refresh the
            // live state and entry ids from it the way stock compaction does after appending.
            this._refreshFinalizedContext();
            const sessionContext = { messages: this.agent.state.messages };
            if (precomputed.details?.source === "rubato-history-notes-v1") {
                // Retire only checkpoint requests belonging to the completed
                // window, before the loop can emit or persist queued messages.
                // User input and unrelated extension notifications stay ordered.
                this.agent.removeQueuedMessages((message) =>
                    message.role === "custom" &&
                    message.customType === "rubato-context-checkpoint-request" &&
                    message.details?.windowId !== precomputed.details.window.windowId);
            }
            precomputed.estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);
            this.getMessageRevision();
            // A precomputed window has no generation phase. Publish start only
            // after its atomic commit so synchronous listeners cannot mutate the
            // checked source between validation and persistence.
            this._emit({ type: "compaction_start", reason,
                contextMode: precomputed.details?.source === "rubato-history-notes-v1" ? "history-notes" : "summary" });
            started = true;
            await this._extensionRunner.emit({
                type: "session_compact",
                compactionEntry,
                fromExtension: true,
                reason,
                willRetry: false,
            });
            this._emit({ type: "compaction_end", reason, result: precomputed, aborted: false, willRetry: false });
            return { applied: true, reason: "ok" };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (committed && !started) this._emit({ type: "compaction_start", reason });
            this._emit({
                type: "compaction_end",
                reason,
                result: undefined,
                aborted: controller.signal.aborted,
                willRetry: false,
                errorMessage: controller.signal.aborted ? undefined : "Compaction failed: " + errorMessage,
            });
            await this._emitSessionCompactFailed({
                reason,
                errorMessage: controller.signal.aborted ? undefined : "Compaction failed: " + errorMessage,
                aborted: controller.signal.aborted,
                willRetry: false,
                fromExtension: true,
            });
            if (committed) throw error;
            return { applied: false, reason: "rejected" };
        }
        finally {
            signal?.removeEventListener("abort", abortController);
            if (this._compactionAbortController === controller) this._compactionAbortController = undefined;
            this._resolveIdleWaitIfIdle();
        }
    }
    /** Generate Pi's built-in compaction summary for manual and automatic compaction. */
    async _runDefaultCompaction(preparation, model, customInstructions, signal, reason) {`,
    "atomic-apply",
  );
  next = replaceOnce(
    next,
    `            getContextUsage: () => this.getContextUsage(),
            compact: (options) => {`,
    `            getContextUsage: () => this.getContextUsage(),
            getMessageRevision: () => this.getMessageRevision(),
            applyCompaction: (precomputed, options) => this.applyCompaction(precomputed, options),
           compact: (options) => {`,
   "extension-bindings",
 );
  next = replaceOnce(
    next,
    `    _expandSkillCommand(text) {
        if (!text.startsWith("/skill:"))
            return text;`,
    `    _expandSkillCommand(text) {
        const expandOne = (raw) => {
            const spaceIndex = raw.indexOf(" ");
            const skillName = spaceIndex === -1 ? raw.slice(7) : raw.slice(7, spaceIndex);
            const args = spaceIndex === -1 ? "" : raw.slice(spaceIndex + 1).trim();
            const skill = this.resourceLoader.getSkills().skills.find((s) => s.name === skillName);
            if (!skill)
                return raw;
            try {
                const content = readFileSync(skill.filePath, "utf-8");
                const body = stripFrontmatter(content).trim();
                const skillBlock = \`<skill name="\${skill.name}" location="\${skill.filePath}">\\nReferences are relative to \${skill.baseDir}.\\n\\n\${body}\\n</skill>\`;
                return args ? \`\${skillBlock}\\n\\n\${args}\` : skillBlock;
            }
            catch (err) {
                this._extensionRunner.emitError({
                    extensionPath: skill.filePath,
                    event: "skill_expansion",
                    error: err instanceof Error ? err.message : String(err),
                });
                return raw;
            }
        };
        if (text.startsWith("/skill:") || text.startsWith("\$skill:"))
            return expandOne(text.startsWith("\$skill:") ? \`/skill:\${text.slice(7)}\` : text);
        return text.replace(/(^|\\s)([$/])skill:([a-zA-Z][a-zA-Z0-9:_-]*)(?=\\s|$)/g, (whole, lead, sigil, name) => {
            const expanded = expandOne(\`/skill:\${name}\`);
            return expanded === \`/skill:\${name}\` ? whole : \`\${lead}\${expanded}\`;
        });`,
    "inline-skill",
  );
  return next;
}

function patchAgentSessionTypes(source) {
  let next = replaceOnce(
    source,
    `    type: "compaction_start";
    reason: "manual" | "threshold" | "overflow";`,
    `    type: "compaction_start";
    reason: "manual" | "threshold" | "overflow" | "extension";
    contextMode?: "history-notes" | "summary";`,
    "compaction-start-reason",
  );
  next = replaceOnce(
    next,
    `    type: "compaction_end";
    reason: "manual" | "threshold" | "overflow";`,
    `    type: "compaction_end";
    reason: "manual" | "threshold" | "overflow" | "extension";`,
    "compaction-end-reason",
  );
  next = replaceOnce(
    next,
    `    private _resolveIdleWait;
    /** Tracks pending steering messages for UI display. Removed when delivered. */`,
    `    private _resolveIdleWait;
    private _messageRevision;
    private _messageRevisionLeaf;
    private _messageRevisionLength;
    private _messageRevisionTail;
    /** Tracks pending steering messages for UI display. Removed when delivered. */`,
    "revision-fields",
  );
  next = replaceOnce(
    next,
    `    private _resolveIdleWaitIfIdle;
    private _emitAgentSettled;`,
    `    private _resolveIdleWaitIfIdle;
    getMessageRevision(): number;
    private _emitAgentSettled;`,
    "revision-method",
  );
  next = replaceOnce(
    next,
    `    private _runDefaultCompaction;
    private _clearManualCompactionState;`,
    `    applyCompaction(precomputed: CompactionResult, options: {
        reason: "extension";
        expectedRevision?: number;
        signal?: AbortSignal;
    }): Promise<{
        applied: true;
        reason: "ok";
    } | {
        applied: false;
        reason: "stale" | "rejected";
    }>;
    private _runDefaultCompaction;
    private _clearManualCompactionState;`,
    "apply-method",
  );
  return next;
}

function patchMessagesRuntime(source) {
  const marker = 'import { notesAwareSummaryMessage } from "../rubato-features/context-notes/src/context-notes/engine-gate.mjs";';
  const remapImport = 'import { remapHiddenCustomTurns } from "../rubato-features/context-window/remap-hidden-custom-turns.mjs";';
  unpatched(source, marker, "messages-runtime");
  unpatched(source, remapImport, "messages-remap");
  unpatched(source, "remapHiddenCustomTurns(messages", "messages-convertToLlm");
  let next = `${marker}\n${remapImport}\n${source}`;
  next = replaceOnce(
    next,
    `export function createCompactionSummaryMessage(summary, tokensBefore, timestamp) {
    return {`,
    `export function createCompactionSummaryMessage(summary, tokensBefore, timestamp) {
    const windowMessage = notesAwareSummaryMessage(summary, timestamp);
    if (windowMessage) return windowMessage;
    return {`,
    "window-carrier",
  );
  next = replaceOnce(
    next,
    `export function convertToLlm(messages) {
    return messages
        .map((m) => {`,
    `export function convertToLlm(messages) {
    return remapHiddenCustomTurns(messages, (m) => {`,
    "convertToLlm-remap",
  );
  next = replaceOnce(
    next,
    `    })
        .filter((m) => m !== undefined);
}`,
    `    });
}`,
    "convertToLlm-remap-close",
  );
  return next;
}

function patchMessagesTypes(source) {
  let next = replaceOnce(
    source,
    `import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";`,
    `import type { ImageContent, Message, TextContent, UserMessage } from "@earendil-works/pi-ai";`,
    "user-message-import",
  );
  next = replaceOnce(
    next,
    `export declare function createCompactionSummaryMessage(summary: string, tokensBefore: number, timestamp: string): CompactionSummaryMessage;`,
    `export declare function createCompactionSummaryMessage(summary: string, tokensBefore: number, timestamp: string): CompactionSummaryMessage | UserMessage;`,
    "window-carrier-return",
  );
  return next;
}

function patchSdkRuntime(source) {
  const marker = 'import { assertSessionReady } from "../rubato-features/context-notes/src/context-notes/engine-gate.mjs";';
  unpatched(source, marker, "sdk-runtime");
  let next = replaceOnce(
    source,
    'import { AgentSession, markRuntimeStreamFunction } from "./agent-session.js";',
    `import { AgentSession, markRuntimeStreamFunction } from "./agent-session.js";\n${marker}`,
    "sdk-admission-import",
  );
  next = replaceOnce(
    next,
    `        transformContext: async (messages) => {
            const runner = extensionRunnerRef.current;
            if (!runner)
                return messages;
            return runner.emitContext(messages);
        },`,
    `        transformContext: async (messages) => {
            const runner = extensionRunnerRef.current;
            const transformed = runner ? await runner.emitContext(messages) : messages;
            // emitContext reports extension failures and continues. The history-notes
            // owner must still fail closed immediately before the provider call.
            assertSessionReady(sessionManager, transformed, { abort: () => agent.abort() });
            return transformed;
        },`,
    "provider-admission",
  );
  return next;
}

function patchSettingsRuntime(source) {
  const marker = 'import { installSettingsGate } from "../rubato-features/context-notes/src/context-notes/engine-gate.mjs";';
  unpatched(source, marker, "settings-runtime");
  return `${marker}\n${source}\ninstallSettingsGate(SettingsManager);\n`;
}

function patchExtensionTypes(source) {
  let next = replaceOnce(
    source,
    `export interface CompactOptions {
    customInstructions?: string;
    onComplete?: (result: CompactionResult) => void;
    onError?: (error: Error) => void;
}
/**
 * Context passed to extension event handlers.`,
    `export interface CompactOptions {
    customInstructions?: string;
    onComplete?: (result: CompactionResult) => void;
    onError?: (error: Error) => void;
}
export interface ApplyCompactionOptions {
    reason: "extension";
    expectedRevision?: number;
    signal?: AbortSignal;
}
export type ApplyCompactionResult = {
    applied: true;
    reason: "ok";
} | {
    applied: false;
    reason: "stale" | "rejected";
};
/**
 * Context passed to extension event handlers.`,
    "apply-types",
  );
  next = replaceOnce(
    next,
    `    /** Trigger compaction without awaiting completion. */
    compact(options?: CompactOptions): void;
    /** Get the current effective system prompt. */`,
    `    /** Trigger compaction without awaiting completion. */
    compact(options?: CompactOptions): void;
    /** Current revision of the persisted leaf and live message tail. */
    getMessageRevision(): number;
    /** Atomically apply a controller-prepared context window at a matching revision. */
    applyCompaction(precomputed: CompactionResult, options: ApplyCompactionOptions): Promise<ApplyCompactionResult>;
    /** Get the current effective system prompt. */`,
    "context-api",
  );
  next = replaceOnce(
    next,
    `    getContextUsage: () => ContextUsage | undefined;
    compact: (options?: CompactOptions) => void;
    getSystemPrompt: () => string;`,
    `    getContextUsage: () => ContextUsage | undefined;
    compact: (options?: CompactOptions) => void;
    getMessageRevision: () => number;
    applyCompaction: (precomputed: CompactionResult, options: ApplyCompactionOptions) => Promise<ApplyCompactionResult>;
    getSystemPrompt: () => string;`,
    "context-actions",
  );
  next = next.replaceAll(
    `reason: "manual" | "threshold" | "overflow";`,
    `reason: "manual" | "threshold" | "overflow" | "extension";`,
  );
  return next;
}

function patchRunnerRuntime(source) {
  let next = replaceOnce(
    source,
    `    compactFn = () => { };
    getSystemPromptFn = () => "";`,
    `    compactFn = () => { };
    getMessageRevisionFn = () => 0;
    applyCompactionFn = async () => ({ applied: false, reason: "rejected" });
    getSystemPromptFn = () => "";`,
    "runner-fields",
  );
  next = replaceOnce(
    next,
    `        this.compactFn = contextActions.compact;
        this.getSystemPromptFn = contextActions.getSystemPrompt;`,
    `        this.compactFn = contextActions.compact;
        this.getMessageRevisionFn = contextActions.getMessageRevision;
        this.applyCompactionFn = contextActions.applyCompaction;
        this.getSystemPromptFn = contextActions.getSystemPrompt;`,
    "runner-bind",
  );
  next = replaceOnce(
    next,
    `            compact: (options) => {
                runner.assertActive();
                runner.compactFn(options);
            },
            getSystemPrompt: () => {`,
    `            compact: (options) => {
                runner.assertActive();
                runner.compactFn(options);
            },
            getMessageRevision: () => {
                runner.assertActive();
                return runner.getMessageRevisionFn();
            },
            applyCompaction: (precomputed, options) => {
                runner.assertActive();
                return runner.applyCompactionFn(precomputed, options);
            },
            getSystemPrompt: () => {`,
    "runner-context",
  );
  return next;
}

function patchRunnerTypes(source) {
  return replaceOnce(
    source,
    `    private compactFn;
    private getSystemPromptFn;`,
    `    private compactFn;
    private getMessageRevisionFn;
    private applyCompactionFn;
    private getSystemPromptFn;`,
    "runner-fields",
  );
}

function patchExtensionIndexTypes(source) {
  return replaceOnce(
    source,
    `AgentStartEvent, AgentToolResult`,
    `AgentStartEvent, AgentToolResult, ApplyCompactionOptions, ApplyCompactionResult`,
    "extension-index-exports",
  );
}

function patchPublicIndexTypes(source) {
  return replaceOnce(
    source,
    `AgentStartEvent, AgentToolResult`,
    `AgentStartEvent, AgentToolResult, ApplyCompactionOptions, ApplyCompactionResult`,
    "public-index-exports",
  );
}

function patchAgentQueues(source) {
  return replaceOnce(source,
    `    /** Remove all queued steering messages. */
    clearSteeringQueue() {`,
    `    /** Remove selected queued messages without changing the order of the rest. */
    removeQueuedMessages(predicate) {
        for (const queue of [this.steeringQueue, this.followUpQueue]) {
            queue.messages = queue.messages.filter((message) => !predicate(message));
        }
    }
    /** Remove all queued steering messages. */
    clearSteeringQueue() {`,
    "remove-queued-messages");
}

function patchAgentQueueTypes(source) {
  return replaceOnce(source,
    `    /** Remove all queued steering messages. */
    clearSteeringQueue(): void;`,
    `    /** Remove selected queued messages without changing the order of the rest. */
    removeQueuedMessages(predicate: (message: AgentMessage) => boolean): void;
    /** Remove all queued steering messages. */
    clearSteeringQueue(): void;`,
    "remove-queued-messages-types");
}

function patchInteractivePresentation(source) {
  let next = replaceOnce(source,
    'import { createCompactionSummaryMessage, createCustomMessage } from "../../core/messages.js";',
    'import { createCustomMessage } from "../../core/messages.js";\nimport { createContextTransitionMessage } from "../../rubato-features/context-window/presentation.mjs";',
    "presentation-import");
  // 1.0 also renders a compaction that a boundary handler appended (entry_appended).
  next = replaceOnce(next,
    "this.addMessageToChat(createCompactionSummaryMessage(event.entry.summary, event.entry.tokensBefore, event.entry.timestamp));",
    "this.addMessageToChat(createContextTransitionMessage(event.entry.summary, event.entry.tokensBefore, event.entry.timestamp));",
    "appended-presentation");
  next = replaceOnce(next,
    "this.addMessageToChat(createCompactionSummaryMessage(event.result.summary, event.result.tokensBefore, new Date().toISOString()));",
    "this.addMessageToChat(createContextTransitionMessage(event.result.summary, event.result.tokensBefore, new Date().toISOString()));",
    "live-presentation");
  next = replaceOnce(next,
    "            const messages = sessionEntryToContextMessages(entry);",
    `            const messages = entry.type === "compaction"
                ? [createContextTransitionMessage(entry.summary, entry.tokensBefore, entry.timestamp)]
                : sessionEntryToContextMessages(entry);`,
    "restored-presentation");
  return replaceOnce(next,
    "this.showStatusIndicator(new CompactionStatusIndicator(this.ui, event.reason, colorFn));\n                this.ui.requestRender();",
    "this.showStatusIndicator(new CompactionStatusIndicator(this.ui, event.reason, colorFn, event.contextMode));\n                this.ui.requestRender();",
    "progress-presentation");
}

function patchCompactionComponent(source) {
  const next = `import { decodeBootstrap } from "../../../rubato-features/context-notes/src/context-notes/protocol.mjs";\n${source}`;
  return replaceOnce(next,
    `    updateDisplay() {
        this.clear();
        const content = new Container();`,
    `    updateDisplay() {
        this.clear();
        if (decodeBootstrap(this.message.summary)) {
            this.addChild(new Text(theme.fg("customMessageLabel", "Context Optimized"), 0, 0));
            return;
        }
        const content = new Container();`,
    "notes-component");
}

function patchCompactionStatus(source) {
  return replaceOnce(source,
    `    constructor(ui, reason, colorFn) {
        const cancelHint = \`(\${keyText("app.interrupt")} to cancel)\`;
        const label = reason === "manual"`,
    `    constructor(ui, reason, colorFn, contextMode) {
        const cancelHint = \`(\${keyText("app.interrupt")} to cancel)\`;
        const label = contextMode === "history-notes" ? "Optimizing context..." : reason === "manual"`,
    "notes-progress");
}

function patchCompactionStatusTypes(source) {
  return replaceOnce(
    replaceOnce(source,
      'export type CompactionStatusReason = "manual" | "threshold" | "overflow";',
      'export type CompactionStatusReason = "manual" | "threshold" | "overflow" | "extension";',
      "status-reason-types"),
    "constructor(ui: TUI, reason: CompactionStatusReason, colorFn?: (text: string) => string);",
    'constructor(ui: TUI, reason: CompactionStatusReason, colorFn?: (text: string) => string, contextMode?: "history-notes" | "summary");',
    "status-mode-types");
}

const ownedFile = (path, sourcePath) => Object.freeze({
  target: "package",
  packageName: PACKAGE_NAME,
  version: PACKAGE_VERSION,
  path,
  sourcePath,
});

export const files = Object.freeze([
  ownedFile(
    "dist/rubato-features/context-window/presentation.mjs",
    fileURLToPath(new URL("./presentation.mjs", import.meta.url)),
  ),
  ownedFile(
    "dist/rubato-features/context-window/remap-hidden-custom-turns.mjs",
    fileURLToPath(new URL("./remap-hidden-custom-turns.mjs", import.meta.url)),
  ),
]);

export const patches = Object.freeze([
  patch("dist/modes/interactive/interactive-mode.js", "68afc9835bcebaf433b56222ac8ee5f6405312140b4bf13576c56a0ba786607f", patchInteractivePresentation),
  patch("dist/modes/interactive/components/compaction-summary-message.js", "5431ee732f8a7c755aaf8aece8a62e59c1ef2762871382efb1e287d85ec84411", patchCompactionComponent),
  patch("dist/modes/interactive/components/status-indicator.js", "bf3ba6649b4018d3c7a795911aa6417cb9399efad56667229ef91450ec60e0d9", patchCompactionStatus),
  patch("dist/modes/interactive/components/status-indicator.d.ts", "4d9f70860ce6c96d085b7d8995c9921e3b20e7ccafc7231fad912ba2272de485", patchCompactionStatusTypes),
  patch("dist/agent.js", "f45ae001e2b14fced8ae151f0a00303b5fbdb5fc4b25418d45de6a5546f48a8c", patchAgentQueues, "@earendil-works/pi-agent-core"),
  patch("dist/agent.d.ts", "05968f90cf20eec86cfd352c6a87dff94f7e177d8579c3864697e8a7bb773ace", patchAgentQueueTypes, "@earendil-works/pi-agent-core"),
  patch("dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSessionRuntime),
  patch("dist/core/agent-session.d.ts", "c3827999764710ba9df198ec3de41c1e9224c22ef3213a167659b3bd0a8cc19b", patchAgentSessionTypes),
  patch("dist/core/messages.js", "47736f10fc5853e140a065b7acef7a9e59d85818b82678150b9a921f9ca0308b", patchMessagesRuntime),
  patch("dist/core/messages.d.ts", "49f13107d48bb353ad4307180f554e040250374d530ab0a9070477918bc4a114", patchMessagesTypes),
  patch("dist/core/sdk.js", "3a7c93000e0f84b4e6c8460dfdc3aab0f823bd6490cc1cf36183e5677feffb18", patchSdkRuntime),
  patch("dist/core/settings-manager.js", "085b382b0f94c4fcbcdefcd7085edb36821362f8460c80c3127b13cf42aa403c", patchSettingsRuntime),
  patch("dist/core/extensions/types.d.ts", "958b9595c7555235c5714db02291fe18f1c415754077e240aebd55799fd79f29", patchExtensionTypes),
  patch("dist/core/extensions/runner.js", "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b", patchRunnerRuntime),
  patch("dist/core/extensions/runner.d.ts", "70d49293940ade7d2f4372279fd9844a069eab0c4bc95461a88e57068f82fef9", patchRunnerTypes),
  patch("dist/core/extensions/index.d.ts", "363657fd6f521b06a5dce8d814f382a489fd8eb3d9d879525c6d9847b1479425", patchExtensionIndexTypes),
  patch("dist/index.d.ts", "c11e0b9866c25beca811d37691f5c764a98433ed179ced530f6542295bf6ff58", patchPublicIndexTypes),
]);

export const feature = Object.freeze({ id: "context-window", patches, files });
