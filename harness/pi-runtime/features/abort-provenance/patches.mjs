import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";
const FEATURE_IMPORT = 'import { AbortProvenance } from "../rubato-features/abort-provenance/state.mjs";';

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[abort-provenance:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[abort-provenance:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) {
    throw new Error(`[abort-provenance:${label}] expected anchor is missing (already patched)`);
  }
}

function patch(path, preimageSha256, apply) {
  return Object.freeze({
    id: `abort-provenance:${path}`,
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path,
    preimageSha256,
    apply,
  });
}

function patchAgentSessionRuntime(source) {
  unpatched(source, FEATURE_IMPORT, "agent-session");
  let next = replaceOnce(
    source,
    'import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.js";',
    `import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.js";\n${FEATURE_IMPORT}`,
    "session-import",
  );
  next = replaceOnce(
    next,
    `    _retryAbortController = undefined;
    _retryAttempt = 0;
`,
    `    _retryAbortController = undefined;
    _retryAttempt = 0;
    _abortProvenance = new AbortProvenance();
`,
    "session-state",
  );
  next = replaceOnce(
    next,
    `        // Emit to extensions first, then notify public listeners.
        await this._emitExtensionEvent(event);
        this._emit(event.type === "agent_end" ? { ...event, willRetry: this._willRetryAfterAgentEnd(event) } : event);`,
    `        // Compute retry intent once so extensions and session listeners see one event object.
        const agentEndWillRetry = event.type === "agent_end" && this._willRetryAfterAgentEnd(event);
        const extensionEvent = await this._emitExtensionEvent(event, agentEndWillRetry);
        // Keep the boundary open through synchronous AgentSession listeners. A user abort
        // racing either consumer joins this same event instead of emitting session_abort.
        if (event.type === "agent_end") {
            try {
                this._emit(extensionEvent);
            }
            finally {
                this._abortProvenance.closeAgentEndBoundary();
            }
        }
        else {
            this._emit(event);
        }`,
    "agent-event-boundary",
  );
  next = replaceOnce(
    next,
    `    async _emitExtensionEvent(event) {
        if (event.type === "agent_start") {`,
    `    async _emitExtensionEvent(event, agentEndWillRetry = false) {
        if (event.type === "agent_start") {`,
    "extension-event-signature",
  );
  next = replaceOnce(
    next,
    `        else if (event.type === "agent_end") {
            await this._extensionRunner.emit({ type: "agent_end", messages: event.messages });
        }`,
    `        else if (event.type === "agent_end") {
            const extensionEvent = this._abortProvenance.beginAgentEnd(event.messages, agentEndWillRetry);
            try {
                await this._extensionRunner.emit(extensionEvent);
            }
            finally {
                this._abortProvenance.endAgentEnd(extensionEvent);
            }
            return extensionEvent;
        }`,
    "extension-agent-end",
  );
  // pi reserves a run before before_agent_start. An abort in that gap still has an
  // agent_end if preparation succeeds; if it fails, the gap event remains the only stop.
  next = replaceOnce(next,
    `        this._agentRunAbortRequested = false;
        let messages;`,
    `        this._agentRunAbortRequested = false;
        this._startingRun = {};
        let messages;`, "startup-reserved");
  next = replaceOnce(next,
    `            this._isAgentRunActive = false;
            this._flushPendingBashMessages();`,
    `            this._startingRun = undefined;
            this._abortProvenance.takeStopContinuation();
            this._isAgentRunActive = false;
            this._flushPendingBashMessages();`, "startup-failed");
  next = replaceOnce(next,
    `        if (event.type === "agent_start" && this._agentRunAbortRequested)
            this.agent.abort();`,
    `        if (event.type === "agent_start") {
            const starting = this._startingRun;
            this._startingRun = undefined;
            if (this._agentRunAbortRequested) {
                if (starting?.source) {
                    starting.joined = true;
                    this._abortProvenance.beginAbort(starting.source, { agentActive: true, sessionRunActive: true });
                }
                this.agent.abort();
            }
        }`, "startup-abort");
  // 0.86 added its own `_agentRunAbortRequested` guard at the same decision points. The
  // patch keeps upstream's guards verbatim and interleaves ours: `takeStopContinuation()`
  // is also armed by a provider-aborted agent_end, which no `abort()` call covers.
  next = replaceOnce(
    next,
    `    async _handlePostAgentRun() {
        const message = this._lastAssistantMessage;
        this._lastAssistantMessage = undefined;
        if (this._agentRunAbortRequested) {
            this._finishCancelledRetry();
            return false;
        }
        if (!message)
            return this.agent.hasQueuedMessages();
        if (this._isRetryableError(message) && (await this._prepareRetry(message))) {
            if (this._agentRunAbortRequested)
                this._finishCancelledRetry();
            this._failedResponse = message;
            return !this._agentRunAbortRequested;
        }
        if (this._agentRunAbortRequested) {
            this._finishCancelledRetry();
            return false;
        }
        if (message.stopReason === "error" && this._retryAttempt > 0) {
            this._emit({
                type: "auto_retry_end",
                success: false,
                attempt: this._retryAttempt,
                finalError: message.errorMessage,
            });
            this._retryAttempt = 0;
        }
        if (await this._checkCompaction(message)) {
            return !this._agentRunAbortRequested;
        }
        // The low-level loop drains both queues before agent_end. Messages queued by
        // agent_end handlers require a fresh run before pre-settlement handlers fire.
        return !this._agentRunAbortRequested && this.agent.hasQueuedMessages();
    }`,
    `    async _handlePostAgentRun() {
        const message = this._lastAssistantMessage;
        this._lastAssistantMessage = undefined;
        // The flag belongs to this post-run decision. Consume it up front so the early
        // returns below cannot leak it into the next run, then re-check it after every
        // await where a fresh abort can land.
        const stopContinuation = this._abortProvenance.takeStopContinuation();
        if (this._agentRunAbortRequested) {
            this._finishCancelledRetry();
            return false;
        }
        if (stopContinuation) {
            return false;
        }
        if (!message)
            return this.agent.hasQueuedMessages();
        if (this._isRetryableError(message)) {
            const retryPrepared = await this._prepareRetry(message);
            if (this._abortProvenance.takeStopContinuation()) {
                return false;
            }
            if (this._agentRunAbortRequested) {
                this._finishCancelledRetry();
                return false;
            }
            if (retryPrepared) {
                this._failedResponse = message;
                return true;
            }
        }
        if (this._agentRunAbortRequested) {
            this._finishCancelledRetry();
            return false;
        }
        if (message.stopReason === "error" && this._retryAttempt > 0) {
            this._emit({
                type: "auto_retry_end",
                success: false,
                attempt: this._retryAttempt,
                finalError: message.errorMessage,
            });
            this._retryAttempt = 0;
        }
        const compacted = await this._checkCompaction(message);
        if (this._abortProvenance.takeStopContinuation()) {
            return false;
        }
        if (compacted) {
            return !this._agentRunAbortRequested;
        }
        // The low-level loop drains both queues before agent_end. Messages queued by
        // agent_end handlers require a fresh run before pre-settlement handlers fire.
        return !this._agentRunAbortRequested && this.agent.hasQueuedMessages();
    }`,
    "post-run-stop",
  );
  // 1.0 skips _handlePostAgentRun entirely once \`_agentRunAbortRequested\` is set, so a
  // stop armed by an abort that joined this run's agent_end boundary was never consumed and
  // silently cancelled the next run's first retry. The flag only governs this run.
  next = replaceOnce(
    next,
    `        finally {
            if (this._agentRunAbortRequested)
                this._finishCancelledRetry();
            this._failedResponse = undefined;`,
    `        finally {
            this._abortProvenance.takeStopContinuation();
            if (this._agentRunAbortRequested)
                this._finishCancelledRetry();
            this._failedResponse = undefined;`,
    "run-scoped-stop",
  );
  next = replaceOnce(
    next,
    `    clearQueue() {
        const steering = [...this._steeringMessages];
        const followUp = [...this._followUpMessages];`,
    `    clearQueue(options) {
        const steering = [...this._steeringMessages];
        const followUp = [...this._followUpMessages];
        this._abortProvenance.noteClearedQueue(steering.length > 0 || followUp.length > 0, options?.abortWillFollow === true);`,
    "queue-gap-marker",
  );
  next = replaceOnce(
    next,
    `    /**
     * Abort current operation and wait for agent to become idle.
     */
    async abort() {
        if (this._isAgentRunActive) {
            this._agentRunAbortRequested = true;
        }
        this.abortRetry();
        this.abortCompaction();
        this.abortBranchSummary();
        if (this._isBeforeSettle)
            this._abortDuringBeforeSettle = true;
        this.agent.abort();
        await this.waitForIdle();
    }`,
    `    async _emitSessionAbort() {
        const event = { type: "session_abort" };
        await this._extensionRunner.emit(event);
        this._emit(event);
    }
    /**
     * Abort current operation and wait for agent to become idle.
     */
    async abort(source = "user") {
        const starting = this._startingRun;
        if (starting && starting.source !== "user") starting.source = source;
        const decision = this._abortProvenance.beginAbort(source, {
            agentActive: this.agent.state.isStreaming,
            sessionRunActive: this._isAgentRunActive,
            retrying: this._retryAbortController !== undefined,
            compacting: this.isCompacting,
            pendingMessages: this.pendingMessageCount > 0,
        });
        // 0.86 owns this flag; a system abort must arm it the same way a user abort does.
        if (this._isAgentRunActive) {
            this._agentRunAbortRequested = true;
        }
        this.abortRetry();
        if (this.isCompacting) {
            this.abortCompaction();
        }
        this.abortBranchSummary();
        // 1.0: an abort during the agent_before_settle boundary must stop its continuation
        // whether or not an agent request is still streaming.
        if (this._isBeforeSettle)
            this._abortDuringBeforeSettle = true;
        if (decision.abortCurrentAgent) {
            this.agent.abort();
        }
        await this.waitForIdle();
        if (decision.emitSessionAbort) {
            try {
                if (!starting?.joined) await this._emitSessionAbort();
            }
            finally {
                this._abortProvenance.finishGapAbort();
            }
        }
    }`,
    "abort-entry",
  );
  next = replaceOnce(
    next,
    `    async compact(customInstructions) {
        await this.abort();
        this._compactionAbortController = new AbortController();`,
    `    async compact(customInstructions) {
        await this.abort("system");
        this._compactionAbortController = new AbortController();`,
    "manual-compact-source",
  );
  next = replaceOnce(
    next,
    `            abort: () => {
                if (this._extensionAbortHandler) {`,
    `            abort: (source) => {
                if (source === "system") {
                    void this.abort("system");
                    return;
                }
                if (this._extensionAbortHandler) {`,
    "extension-abort-source",
  );
  return next;
}

function patchExtensionRunner(source) {
  return replaceOnce(
    source,
    `            abort: () => {
                runner.assertActive();
                runner.abortFn();`,
    `            abort: (source) => {
                runner.assertActive();
                runner.abortFn(source);`,
    "runner-abort-source",
  );
}

function patchAgentSessionTypes(source) {
  unpatched(source, 'type: "session_abort";', "agent-session-types");
  let next = replaceOnce(
    source,
    `    type: "agent_end";
    messages: AgentMessage[];
    willRetry: boolean;
} | {
    type: "agent_settled";
    aborted: boolean;
} | {`,
    `    type: "agent_end";
    messages: AgentMessage[];
    willRetry: boolean;
    aborted?: boolean;
    abortSource?: "user" | "system" | "provider";
} | {
    type: "agent_settled";
    aborted: boolean;
} | {
    type: "session_abort";
} | {`,
    "session-event-types",
  );
  next = replaceOnce(
    next,
    `    clearQueue(): {
        steering: string[];
        followUp: string[];
    };`,
    `    clearQueue(options?: {
        abortWillFollow: boolean;
    }): {
        steering: string[];
        followUp: string[];
    };`,
    "clear-queue-options",
  );
  next = replaceOnce(
    next,
    `    /**
     * Abort current operation and wait for agent to become idle.
     */
    abort(): Promise<void>;`,
    `    private _emitSessionAbort;
    /**
     * Abort current operation and wait for agent to become idle.
     */
    abort(source?: "user" | "system"): Promise<void>;`,
    "session-abort-method",
  );
  return next;
}

function patchExtensionTypes(source) {
  unpatched(source, "export interface SessionAbortEvent", "extension-types");
  let next = replaceOnce(
    source,
    `export interface SessionShutdownEvent {
    type: "session_shutdown";
    reason: "quit" | "reload" | "new" | "resume" | "fork";
    /** Destination session file when shutting down due to session replacement. */
    targetSessionFile?: string;
}
/** Preparation data for tree navigation */`,
    `export interface SessionShutdownEvent {
    type: "session_shutdown";
    reason: "quit" | "reload" | "new" | "resume" | "fork";
    /** Destination session file when shutting down due to session replacement. */
    targetSessionFile?: string;
}
/** Fired when a user aborts retry, compaction, or queued work outside an agent_end boundary. */
export interface SessionAbortEvent {
    type: "session_abort";
}
/** Preparation data for tree navigation */`,
    "types-session-abort-event",
  );
  next = replaceOnce(
    next,
    "| SessionCompactFailedEvent | SessionShutdownEvent | SessionBeforeTreeEvent | SessionTreeEvent;",
    "| SessionCompactFailedEvent | SessionShutdownEvent | SessionAbortEvent | SessionBeforeTreeEvent | SessionTreeEvent;",
    "types-session-union",
  );
  next = replaceOnce(
    next,
    `export interface AgentEndEvent {
    type: "agent_end";
    messages: AgentMessage[];
}`,
    `export interface AgentEndEvent {
    type: "agent_end";
    messages: AgentMessage[];
    /** True when this run ended through an abort rather than normal completion. */
    aborted?: boolean;
    /** Whether the session will automatically retry after this boundary. */
    willRetry?: boolean;
    abortSource?: "user" | "system" | "provider";
}`,
    "types-agent-end",
  );
  next = replaceOnce(
    next,
    `    on(event: "session_shutdown", handler: ExtensionHandler<SessionShutdownEvent>): () => void;
`,
    `    on(event: "session_shutdown", handler: ExtensionHandler<SessionShutdownEvent>): () => void;
    on(event: "session_abort", handler: ExtensionHandler<SessionAbortEvent>): () => void;
`,
    "types-api-overload",
  );
  next = replaceOnce(next, "    abort(): void;", '    abort(source?: "user" | "system"): void;', "context-abort");
  next = replaceOnce(next, "    abort: () => void;", '    abort: (source?: "user" | "system") => void;', "action-abort");
  return next;
}

function patchExtensionIndexTypes(source) {
  unpatched(source, "SessionAbortEvent", "extension-index-types");
  return replaceOnce(
    source,
    "SessionInfoChangedEvent, SessionShutdownEvent, SessionStartEvent",
    "SessionInfoChangedEvent, SessionAbortEvent, SessionShutdownEvent, SessionStartEvent",
    "extension-index-export",
  );
}

function patchPublicIndexTypes(source) {
  unpatched(source, "SessionAbortEvent", "public-index-types");
  return replaceOnce(
    source,
    "SessionInfoChangedEvent, SessionShutdownEvent, SessionStartEvent",
    "SessionInfoChangedEvent, SessionAbortEvent, SessionShutdownEvent, SessionStartEvent",
    "public-index-export",
  );
}

export const files = Object.freeze([
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/rubato-features/abort-provenance/state.mjs",
    sourcePath: fileURLToPath(new URL("./state.mjs", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  patch("dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSessionRuntime),
  patch("dist/core/extensions/runner.js", "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b", patchExtensionRunner),
  patch("dist/core/agent-session.d.ts", "c3827999764710ba9df198ec3de41c1e9224c22ef3213a167659b3bd0a8cc19b", patchAgentSessionTypes),
  patch("dist/core/extensions/types.d.ts", "958b9595c7555235c5714db02291fe18f1c415754077e240aebd55799fd79f29", patchExtensionTypes),
  patch("dist/core/extensions/index.d.ts", "363657fd6f521b06a5dce8d814f382a489fd8eb3d9d879525c6d9847b1479425", patchExtensionIndexTypes),
  patch("dist/index.d.ts", "c11e0b9866c25beca811d37691f5c764a98433ed179ced530f6542295bf6ff58", patchPublicIndexTypes),
]);
