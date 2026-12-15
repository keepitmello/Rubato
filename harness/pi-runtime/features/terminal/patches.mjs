import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
import { isBackgroundReport, backgroundKeys } from "./src/background-wakes.mjs";
const featureDir = dirname(fileURLToPath(import.meta.url));

const AGENT_CORE_PACKAGE = "@earendil-works/pi-agent-core";
const CODING_AGENT_PACKAGE = "@earendil-works/pi-coding-agent";
const AGENT_JS_PREIMAGE = "163ad28551f1c38b8eb899a5c9dd89cd9d9005fb7dd9c4abeb008ee380e98c51";
const AGENT_SESSION_JS_PREIMAGE = "35ca1dabd54d98c236c9601b569c2856b726ade392d06b2eaaf50158f48913ab";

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
		`        if (options?.triggerTurn === true && options.deliverAs !== "nextTurn" && isBackgroundReport(appMessage)) {
            if (this._backgroundDisposed) return;
            const receipt = this._rubatoGate().submit(appMessage, options);
            // A settle handler must be able to finish before the deferred prompt runs.
            if (this._isEmittingAgentSettled) {
                void receipt.catch(error => this._emit({ type: "extension_error", error: String(error) }));
                return;
            }
            return receipt;
        }
        if (options?.deliverAs === "nextTurn") {`,
		"background-admission",
	);
	const abort = next.includes('    async abort(source = "user") {')
		? '    async abort(source = "user") {' : '    async abort() {';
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
        this.agent.clearBackgroundNotices?.();
    }
${abort}
        ${abort.includes("source") ? 'if (source === "user") ' : ""}{
            this._backgroundGate?.retire();
            this.agent.clearBackgroundNotices?.();
        }`,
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
