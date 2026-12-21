import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
import { isBackgroundReport, backgroundKeys } from "./src/background-wakes.mjs";
const featureDir = dirname(fileURLToPath(import.meta.url));

const AGENT_CORE_PACKAGE = "@earendil-works/pi-agent-core";
const CODING_AGENT_PACKAGE = "@earendil-works/pi-coding-agent";
const AGENT_JS_PREIMAGE = "f45ae001e2b14fced8ae151f0a00303b5fbdb5fc4b25418d45de6a5546f48a8c";
const AGENT_SESSION_JS_PREIMAGE = "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f";

function replaceOnce(source, before, after, label) {
	const first = source.indexOf(before);
	if (first === -1) throw new Error(`[terminal:${label}] expected anchor is missing`);
	if (source.indexOf(before, first + before.length) !== -1) {
		throw new Error(`[terminal:${label}] expected anchor is ambiguous`);
	}
	return source.slice(0, first) + after + source.slice(first + before.length);
}

export function patchAgentBackgroundQueue(source) {
	let next = replaceOnce(
		source,
		"class PendingMessageQueue {\n",
		`${isBackgroundReport.toString()}
${backgroundKeys.toString()}
function consumeRubatoBackgroundNoticeKey(message, key) {
    if (!isBackgroundReport(message))
        return false;
    const details = message.details;
    if (!details || typeof details !== "object")
        return false;
    if (details.backgroundNoticeKey === key)
        return true;
    if (Array.isArray(details.backgroundNoticeKeys) && details.backgroundNoticeKeys.includes(key)) {
        const remaining = details.backgroundNoticeKeys.filter((item) => item !== key);
        details.backgroundNoticeKeys = remaining;
        return remaining.length === 0;
    }
    return backgroundKeys(message).length === 1 && backgroundKeys(message)[0] === key;
}
class PendingMessageQueue {
`,
		"queue-helpers",
	);
	next = replaceOnce(
		next,
		`    peek() {
        if (this.mode === "all")
            return this.messages.slice();
        const first = this.messages[0];
        return first ? [first] : [];
    }`,
		`    peek() {
        if (this.mode === "all")
            return this.messages.slice();
        const first = this.messages[0];
        if (!first)
            return [];
        if (!isBackgroundReport(first))
            return [first];
        let end = 1;
        while (end < this.messages.length && isBackgroundReport(this.messages[end]))
            end += 1;
        return this.messages.slice(0, end);
    }`,
		"queue-coalesce-peek",
	);
	return replaceOnce(
		next,
		`    /** Remove all queued steering messages. */
    clearSteeringQueue() {`,
		`    clearBackgroundNotices() {
        for (const queue of [this.steeringQueue, this.followUpQueue])
            queue.messages = queue.messages.filter(message => !isBackgroundReport(message));
    }
    /** Remove still-queued background notices whose result was already observed by the agent. */
    retractBackgroundNotice(key) {
        if (typeof key !== "string" || key.length === 0)
            return;
        for (const queue of [this.steeringQueue, this.followUpQueue]) {
            queue.messages = queue.messages.filter((message) => !consumeRubatoBackgroundNoticeKey(message, key));
        }
    }
    /** Remove all queued steering messages. */
    clearSteeringQueue() {`,
		"retract-background-notice",
	);
}

export function patchAgentSessionBackgroundRetract(source) {
	let next = replaceOnce(
		`import { isBackgroundReport, nativeBackgroundGate } from "../../../../../rubato-features/terminal/src/background-wakes.mjs";\n${source}`,
		`        if (options?.deliverAs === "nextTurn") {`,
		`        if (isBackgroundReport(appMessage)) {
            if (this._backgroundDisposed || !this._rubatoGate().accepts(appMessage)) return;
            if (options?.deliverAs !== "nextTurn" && (options?.triggerTurn === true || (this.isStreaming && options?.triggerTurn !== false))) {
                const receipt = this._rubatoGate().submit(appMessage, options);
                // A hook cannot wait for the end of its own admission boundary.
                if (this._isEmittingAgentSettled || this._backgroundPreflights || this.isCompacting) {
                    void receipt.catch(error => this._emit({ type: "extension_error", error: String(error) }));
                    return;
                }
                return receipt;
            }
        }
        if (options?.deliverAs === "nextTurn") {`,
		"background-admission",
	);
	const expand = "        const expandPromptTemplates = options?.expandPromptTemplates ?? true;\n        const preflightResult = options?.preflightResult;\n        // Handle extension commands first";
	next = replaceOnce(next, expand,
		`        this._backgroundPreflights = (this._backgroundPreflights ?? 0) + 1;
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            if (--this._backgroundPreflights === 0) {
                const resume = this._resumeBackground;
                this._resumeBackground = undefined;
                resume?.();
            }
        };
        try {
            return await this._promptWithPriority(text, options, release);
        } finally {
            release();
        }
    }
    async _promptWithPriority(text, options, release) {
${expand}`, "prompt-admission");
	// _startRun reserves the run synchronously. Release queued background work as
	// soon as pi has built the starting messages, not after the provider finishes.
	next = replaceOnce(next, '() => preflightResult?.("started")',
		'() => { release(); preflightResult?.("started"); }', "prompt-started");
	const persist = "                entryId = this.sessionManager.appendCustomMessageEntry(event.message.customType, event.message.content, event.message.display, event.message.details);";
	next = replaceOnce(next, persist,
		`${persist}
                if (isBackgroundReport(event.message)) this._backgroundGate?.commit(event.message);`, "queue-commit");
	next = replaceOnce(next, "        this.agent.clearAllQueues();",
		`        this.agent.clearAllQueues();
        this._backgroundGate?.discardQueue();`, "queue-discard");
	const abort = '    async abort(source = "user") {';
	next = replaceOnce(
		next,
		abort,
		`    _rubatoGate() {
        if (this._backgroundOwner !== this.sessionId) {
            if (this._backgroundGate) this._retireBackground();
            this._backgroundOwner = this.sessionId;
        }
        return this._backgroundGate ??= nativeBackgroundGate(this);
    }
    _retireBackground() {
        this._backgroundGate?.close();
        this._backgroundGate = undefined;
    }
${abort}
        if (source === "user") this._backgroundGate?.retire();`,
		"background-retire",
	);
	next = replaceOnce(
		next,
		`        runner.bindCore({
            sendMessage: (message, options) => {`,
		`        this._backgroundConsumedUnsubscriber?.();
        const wakeBus = this._resourceLoader?.eventBus;
        const offStarted = wakeBus?.on?.("rubato.background.started", payload => this._rubatoGate().started(payload?.key));
        const offConsumed = wakeBus?.on?.("rubato.background.consumed", payload => this._rubatoGate().consume(payload?.key));
        this._backgroundConsumedUnsubscriber = () => { offStarted?.(); offConsumed?.(); };
        runner.bindCore({
            sendMessage: (message, options) => {`,
		"session-retract-listener",
	);
	return replaceOnce(
		next,
		"        this._disconnectFromAgent();",
		`        this._backgroundDisposed = true;
        this._retireBackground();
        this._backgroundConsumedUnsubscriber?.();
        this._backgroundConsumedUnsubscriber = undefined;
        this._disconnectFromAgent();`,
		"session-dispose-unsub",
	);
}

function walk(directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? walk(path) : [path];
	});
}

const runtimeSources = [
	join(featureDir, "LICENSE"),
	join(featureDir, "THIRD_PARTY_NOTICES.md"),
	...walk(join(featureDir, "src")),
	...walk(join(featureDir, "native")),
].sort();

export const patches = Object.freeze([
	Object.freeze({
		id: "terminal:agent-background-queue",
		packageName: AGENT_CORE_PACKAGE,
		version: VERSION,
		path: "dist/agent.js",
		preimageSha256: AGENT_JS_PREIMAGE,
		apply: patchAgentBackgroundQueue,
	}),
	Object.freeze({
		id: "terminal:agent-session-background-retract",
		packageName: CODING_AGENT_PACKAGE,
		version: VERSION,
		path: "dist/core/agent-session.js",
		preimageSha256: AGENT_SESSION_JS_PREIMAGE,
		apply: patchAgentSessionBackgroundRetract,
	}),
]);
export const files = Object.freeze(
	runtimeSources.map((sourcePath) =>
		Object.freeze({
			target: "runtime",
			version: VERSION,
			path: `rubato-features/terminal/${relative(featureDir, sourcePath).split(sep).join("/")}`,
			sourcePath,
		}),
	),
);

export const feature = Object.freeze({ id: "terminal", patches, files });
