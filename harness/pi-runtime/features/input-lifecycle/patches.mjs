import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";
const FEATURE_IMPORT = 'import { InputLifecycle } from "../rubato-features/input-lifecycle/state.mjs";';

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[input-lifecycle:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[input-lifecycle:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) {
    throw new Error(`[input-lifecycle:${label}] expected anchor is missing (already patched)`);
  }
}

function patch(path, preimageSha256, apply) {
  return Object.freeze({
    id: `input-lifecycle:${path}`,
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
    `    /** Tracks pending follow-up messages for UI display. Removed when delivered. */
    _followUpMessages = [];`,
    `    /** Tracks pending follow-up messages for UI display. Removed when delivered. */
    _followUpMessages = [];
    _inputLifecycle = new InputLifecycle();`,
    "session-state",
  );
  next = replaceOnce(
    next,
    `            const messageText = contentText(event.message.content, "");
            // Check steering queue first
            const steeringIndex = this._steeringMessages.indexOf(messageText);
            if (steeringIndex !== -1) {
                this._steeringMessages.splice(steeringIndex, 1);
                this._emitQueueUpdate();
            }
            else {
                // Check follow-up queue
                const followUpIndex = this._followUpMessages.indexOf(messageText);
                if (followUpIndex !== -1) {
                    this._followUpMessages.splice(followUpIndex, 1);
                    this._emitQueueUpdate();
                }
            }`,
    `            const queuedInput = this._inputLifecycle.takeQueuedMessage(event.message);
            if (queuedInput || !this._inputLifecycle.getMessageRecord(event.message)) {
                const messageText = queuedInput?.text ?? contentText(event.message.content, "");
                const queue = queuedInput?.delivery === "followUp" ? this._followUpMessages : this._steeringMessages;
                const queuedIndex = queue.indexOf(messageText);
                if (queuedIndex !== -1) {
                    queue.splice(queuedIndex, 1);
                    this._emitQueueUpdate();
                }
                else if (!queuedInput) {
                    // Preserve stock compatibility for messages queued directly on Agent.
                    const followUpIndex = this._followUpMessages.indexOf(messageText);
                    if (followUpIndex !== -1) {
                        this._followUpMessages.splice(followUpIndex, 1);
                        this._emitQueueUpdate();
                    }
                }
            }`,
    "queue-consume-identity",
  );
  // Keep correlation local to each prompt: two preflights may overlap, and either can
  // lose the race to start a run. settle() ignores inputs already started or queued.
  next = replaceOnce(next, "        this._promptPreflightCount++;", `        let inputId;
        try {
        this._promptPreflightCount++;`, "prompt-input-id");
  next = replaceOnce(next, "prepared = await this._preparePrompt(text, options);",
    "prepared = await this._preparePrompt(text, options, (id) => { inputId = id; });", "admit-input");
  next = replaceOnce(next, "async _preparePrompt(text, options) {",
    "async _preparePrompt(text, options, admit) {", "prepare-input");
  next = replaceOnce(
    next,
    `        const processedInput = await this._runInputHandlers(text, options?.images, options?.source ?? "interactive", this.isStreaming ? options?.streamingBehavior : undefined);`,
    `        const processedInput = await this._runInputHandlers(text, options?.images, options?.source ?? "interactive", this.isStreaming ? options?.streamingBehavior : undefined, options?.rubatoAppText, options?.rubatoAppMessageId, options?.rubatoOrigin);
        admit(processedInput?.inputId);`,
    "prompt-input-id-binding",
  );
  // 0.86 moved the `input` emission into the shared `_runInputHandlers` helper that both
  // `prompt()` and `_queueUserInput()` call, so the old inline emission is gone. The intent
  // is unchanged: every input gets an id at admission, that id rides the `input` event, and
  // the helper owns the terminal "handled" disposition because it owns the handling decision.
  next = replaceOnce(
    next,
    `    async _runInputHandlers(text, images, source, streamingBehavior) {
        if (!this._extensionRunner.hasHandlers("input")) {
            return { text, images };
        }
        const inputResult = await this._extensionRunner.emitInput(text, images, source, streamingBehavior);
        if (inputResult.action === "handled") {
            return undefined;
        }
        if (inputResult.action === "transform") {
            return { text: inputResult.text, images: inputResult.images ?? images };
        }
        return { text, images };
    }`,
    `    async _runInputHandlers(text, images, source, streamingBehavior, rubatoAppText, rubatoAppMessageId, rubatoOrigin) {
        const inputId = this._inputLifecycle.begin({
            sessionId: this.sessionId,
            text,
            images,
            source,
            streamingBehavior,
            rubatoAppText,
            rubatoAppMessageId,
            rubatoOrigin,
        });
        if (!this._extensionRunner.hasHandlers("input")) {
            return { text, images, inputId };
        }
        const inputResult = await this._extensionRunner.emitInput(text, images, source, streamingBehavior, inputId);
        if (inputResult.action === "handled") {
            await this._emitInputDisposition(inputId, "handled");
            return undefined;
        }
        if (inputResult.action === "transform") {
            return { text: inputResult.text, images: inputResult.images ?? images, inputId };
        }
        return { text, images, inputId };
    }`,
    "input-handlers-lifecycle",
  );
  // `steer()`/`followUp()` now reach the same seam as `prompt()`, so they are inputs too:
  // without an id their queued message would fall back to stock string-identity removal,
  // which is exactly the defect this feature exists to remove.
  next = replaceOnce(
    next,
    `    async _queueUserInput(text, images, behavior, source) {
        if (text.startsWith("/")) {
            this._throwIfExtensionCommand(text);
        }
        const processedInput = await this._runInputHandlers(text, images, source, this.isStreaming ? behavior : undefined);
        if (!processedInput)
            return "handled";
        let expandedText = this._expandSkillCommand(processedInput.text);
        expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
        if (behavior === "steer") {
            await this._queueSteer(expandedText, processedInput.images);
        }
        else {
            await this._queueFollowUp(expandedText, processedInput.images);
        }
        return "queued";
    }`,
    `    async _queueUserInput(text, images, behavior, source) {
        if (text.startsWith("/")) {
            this._throwIfExtensionCommand(text);
        }
        const processedInput = await this._runInputHandlers(text, images, source, this.isStreaming ? behavior : undefined);
        if (!processedInput)
            return "handled";
        let expandedText = this._expandSkillCommand(processedInput.text);
        expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
        let disposition = "queued";
        if (behavior === "steer") {
            if ((await this._queueSteer(expandedText, processedInput.images, processedInput.inputId)) === "started") {
                disposition = "started";
            }
        }
        else {
            await this._queueFollowUp(expandedText, processedInput.images, processedInput.inputId);
        }
        await this._emitInputDisposition(processedInput.inputId, disposition);
        return disposition;
    }`,
    "queue-user-input-lifecycle",
  );
  for (const indent of [16, 12]) {
    const line = " ".repeat(indent) + "await this._queuePrompt(prepared.text, prepared.images, options);";
    next = replaceOnce(next, "\n" + line, "\n" + line.replace("options);", "options, inputId);"), "queue-prompt-" + indent);
  }
  next = replaceOnce(next, "async _queuePrompt(text, images, options) {",
    "async _queuePrompt(text, images, options, inputId) {", "queue-prompt-id");
  next = replaceOnce(next,
    `        if (options.streamingBehavior === "followUp") {
            await this._queueFollowUp(text, images);
        }
        else {
            await this._queueSteer(text, images);
        }
        options.preflightResult?.("queued");`,
    `        let disposition = "queued";
        if (options.streamingBehavior === "followUp") {
            await this._queueFollowUp(text, images, inputId);
        }
        else if ((await this._queueSteer(text, images, inputId)) === "started") {
            disposition = "started";
        }
        await this._emitInputDisposition(inputId, disposition);
        options.preflightResult?.(disposition);`, "prompt-queued");
  // Pass the id outside trigger: pi spreads trigger into the public before_agent_start event.
  next = replaceOnce(next,
    `        await this._startRun({ messageType: "user", prompt: prepared.text, images: prepared.images }, () => preflightResult?.("started"));`,
    `        await this._startRun({ messageType: "user", prompt: prepared.text, images: prepared.images }, () => preflightResult?.("started"), inputId);
        }
        catch (error) {
            await this._emitInputDisposition(inputId, "rejected");
            throw error;
        }`, "prompt-started");
  next = replaceOnce(next, "async _startRun(trigger, onStarted) {",
    "async _startRun(trigger, onStarted, inputId) {", "run-input-id");
  next = replaceOnce(next, "messages = await this._prepareRun(trigger);",
    `messages = await this._prepareRun(trigger, inputId);
            if (inputId !== undefined)
                await this._emitInputDisposition(inputId, "started");`, "run-started");
  next = replaceOnce(next, "async _prepareRun(trigger) {",
    "async _prepareRun(trigger, inputId) {", "prepare-run-input-id");
  next = replaceOnce(next,
    `            messages.push({
                role: "user",
                content: [{ type: "text", text }, ...normalized.images],
                timestamp: Date.now(),
            });`,
    `            const userMessage = {
                role: "user",
                content: [{ type: "text", text }, ...normalized.images],
                timestamp: Date.now(),
            };
            this._inputLifecycle.bindMessage(inputId, userMessage, {
                delivery: "submit",
                text: trigger.prompt,
                images: trigger.images,
            });
            messages.push(userMessage);`, "prompt-message-identity");
  next = replaceOnce(
    next,
    `    /**
     * Try to execute an extension command. Returns true if command was found and executed.
     */
    async _tryExecuteExtensionCommand(text) {`,
    `    async _emitInputDisposition(inputId, disposition) {
        const event = this._inputLifecycle.settle(inputId, disposition);
        if (event) {
            await this._extensionRunner.emit(event);
        }
    }
    /**
     * Try to execute an extension command. Returns true if command was found and executed.
     */
    async _tryExecuteExtensionCommand(text) {`,
    "disposition-emitter",
  );
  next = replaceOnce(
    next,
    `    async _queueSteer(text, images) {
        this._steeringMessages.push(text);
        this._emitQueueUpdate();
        const content = [{ type: "text", text }];
        if (images) {
            content.push(...images);
        }
        const message = { role: "user", content, timestamp: Date.now() };
        if (images?.length)
            this._queuedMessagesWithImages.add(message);
        this.agent.steer(message);
    }`,
    `    async _queueSteer(text, images, inputId) {
        this._steeringMessages.push(text);
        this._emitQueueUpdate();
        const content = [{ type: "text", text }];
        if (images) {
            content.push(...images);
        }
        const message = { role: "user", content, timestamp: Date.now() };
        if (images?.length)
            this._queuedMessagesWithImages.add(message);
        this._inputLifecycle.bindMessage(inputId, message, {
            delivery: "steer",
            text,
            images,
            pending: true,
        });
        this.agent.steer(message);
    }`,
    "queue-steer-bind",
  );
  next = replaceOnce(
    next,
    `    async _queueFollowUp(text, images) {
        this._followUpMessages.push(text);
        this._emitQueueUpdate();
        const content = [{ type: "text", text }];
        if (images) {
            content.push(...images);
        }
        const message = { role: "user", content, timestamp: Date.now() };
        if (images?.length)
            this._queuedMessagesWithImages.add(message);
        this.agent.followUp(message);
    }`,
    `    async _queueFollowUp(text, images, inputId) {
        this._followUpMessages.push(text);
        this._emitQueueUpdate();
        const content = [{ type: "text", text }];
        if (images) {
            content.push(...images);
        }
        const message = { role: "user", content, timestamp: Date.now() };
        if (images?.length)
            this._queuedMessagesWithImages.add(message);
        this._inputLifecycle.bindMessage(inputId, message, {
            delivery: "followUp",
            text,
            images,
            pending: true,
        });
        this.agent.followUp(message);
    }`,
    "queue-followup-bind",
  );
  next = replaceOnce(
    next,
    `        this._steeringMessages = [];
        this._followUpMessages = [];
        this.agent.clearAllQueues();`,
    `        this._steeringMessages = [];
        this._followUpMessages = [];
        this._inputLifecycle.clearQueuedMessages();
        this.agent.clearAllQueues();`,
    "queue-clear-identity",
  );
  return next;
}

function patchExtensionTypes(source) {
  unpatched(source, "export interface InputDispositionEvent", "extension-types");
  let next = replaceOnce(
    source,
    `export interface InputEvent {
    type: "input";
    /** The input text */`,
    `export interface InputEvent {
    type: "input";
    /** Correlates this input with its terminal disposition in this session. */
    inputId: string;
    /** The input text */`,
    "types-input-id",
  );
  next = replaceOnce(
    next,
    `    streamingBehavior?: "steer" | "followUp";
}
/** Result from input event handler */`,
    `    streamingBehavior?: "steer" | "followUp";
}
/** Fired exactly once after interception and admission determine input ownership. */
export interface InputDispositionEvent {
    type: "input_disposition";
    inputId: string;
    disposition: "handled" | "queued" | "started" | "rejected";
}
/** Result from input event handler */`,
    "types-disposition-event",
  );
  next = replaceOnce(
    next,
    "| UserBashEvent | InputEvent | ToolCallEvent | ToolResultEvent;",
    "| UserBashEvent | InputEvent | InputDispositionEvent | ToolCallEvent | ToolResultEvent;",
    "types-extension-union",
  );
  next = replaceOnce(
    next,
    `    on(event: "input", handler: ExtensionHandler<InputEvent, InputEventResult>): () => void;
    /** Register a tool`,
    `    on(event: "input", handler: ExtensionHandler<InputEvent, InputEventResult>): () => void;
    on(event: "input_disposition", handler: ExtensionHandler<InputDispositionEvent>): () => void;
    /** Register a tool`,
    "types-api-overload",
  );
  return next;
}

function patchRunnerRuntime(source) {
  unpatched(source, "inputId,\n                    text: currentText", "runner-runtime");
  let next = replaceOnce(
    source,
    "    async emitInput(text, images, source, streamingBehavior) {",
    "    async emitInput(text, images, source, streamingBehavior, inputId) {",
    "runner-signature",
  );
  next = replaceOnce(
    next,
    `                    const event = {
                        type: "input",
                        text: currentText,`,
    `                    const event = {
                        type: "input",
                        inputId,
                        text: currentText,`,
    "runner-event-id",
  );
  return next;
}

function patchRpcRuntime(source) {
  return replaceOnce(
    source,
    '                    source: "rpc",\n                    preflightResult:',
    '                    source: "rpc",\n                    rubatoAppText: command.rubatoAppText,\n                    rubatoAppMessageId: command.rubatoAppMessageId,\n                    rubatoOrigin: command.rubatoOrigin,\n                    preflightResult:',
    "prompt-app-original",
  );
}

function patchRunnerTypes(source) {
  unpatched(source, "streamingBehavior: \"steer\" | \"followUp\" | undefined, inputId: string", "runner-types");
  return replaceOnce(
    source,
    `    emitInput(text: string, images: ImageContent[] | undefined, source: InputSource, streamingBehavior?: "steer" | "followUp"): Promise<InputEventResult>;`,
    `    emitInput(text: string, images: ImageContent[] | undefined, source: InputSource, streamingBehavior: "steer" | "followUp" | undefined, inputId: string): Promise<InputEventResult>;`,
    "runner-types-signature",
  );
}

function patchExtensionIndexTypes(source) {
  unpatched(source, "InputDispositionEvent", "extension-index-types");
  return replaceOnce(
    source,
    "InlineExtension, InputEvent, InputEventResult, InputSource",
    "InlineExtension, InputDispositionEvent, InputEvent, InputEventResult, InputSource",
    "extension-index-export",
  );
}

function patchPublicIndexTypes(source) {
  unpatched(source, "InputDispositionEvent", "public-index-types");
  return replaceOnce(
    source,
    "InlineExtension, InputEvent, InputEventResult, InputSource",
    "InlineExtension, InputDispositionEvent, InputEvent, InputEventResult, InputSource",
    "public-index-export",
  );
}

export const files = Object.freeze([
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/rubato-features/input-lifecycle/state.mjs",
    sourcePath: fileURLToPath(new URL("./state.mjs", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  patch("dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSessionRuntime),
  patch("dist/core/extensions/types.d.ts", "958b9595c7555235c5714db02291fe18f1c415754077e240aebd55799fd79f29", patchExtensionTypes),
  patch("dist/core/extensions/runner.js", "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b", patchRunnerRuntime),
  patch("dist/core/extensions/runner.d.ts", "70d49293940ade7d2f4372279fd9844a069eab0c4bc95461a88e57068f82fef9", patchRunnerTypes),
  patch("dist/core/extensions/index.d.ts", "363657fd6f521b06a5dce8d814f382a489fd8eb3d9d879525c6d9847b1479425", patchExtensionIndexTypes),
  patch("dist/index.d.ts", "c11e0b9866c25beca811d37691f5c764a98433ed179ced530f6542295bf6ff58", patchPublicIndexTypes),
  patch("dist/modes/rpc/rpc-mode.js", "ac22c3fc51f351427a575a703706bc72a191271d736fdd213c55a7e4ca50e20e", patchRpcRuntime),
]);
