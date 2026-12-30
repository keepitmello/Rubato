import { isAbsolute, join } from "node:path";
import { getShellEnv } from "./host/shell.ts";
import { encodedSessionId } from "./host/sidecar-store.ts";
import { isAnthropicBashEnabled } from "./host/routing.ts";
import { TERMINAL_MONITOR_STATE_EVENT, WAKE_SOURCE_STATE_EVENT } from "./host/monitor-state-event.ts";
import { SettingsManager, type ExtensionAPI, type ExtensionContext } from "./host-sdk.ts";
import { acquireTerminalLease, releaseTerminalLease } from "./manifest-lease.ts";
import { MonitorNotifier } from "./monitor-notify.ts";
import { MONITOR_STATUS_KEY } from "./monitor-status.ts";
import { MonitorStatusTicker } from "./monitor-status-ticker.ts";
import {
	BACKGROUND_NOTICE_CONSUMED_EVENT,
	getTerminalNotificationDelivery,
	NON_INTERACTIVE_MODES,
	TERMINAL_NOTIFICATION_CUSTOM_TYPE,
	terminalBackgroundNoticeKey,
	TerminalNotifier,
} from "./notify.ts";
import {
	PENDING_DELIVERY_TTL_MS,
	TERMINAL_AWAITED_WAKES_REQUEST,
	TERMINAL_CLEAR_PERSISTED_REQUEST,
	TERMINAL_PENDING_WORK_REQUEST,
	terminalAwaitedWakes,
	terminalPendingWork,
	UNBOUNDED_BACKGROUND_HOLD_MS,
} from "./pending-work.ts";
import { type RestoreDigest, restoreTerminalState, stubRestoreHandlers } from "./restore.ts";
import type { TerminalRuntimeSession } from "./runtime-session.ts";
import {
	claimParkedBundle,
	parkBundle,
	type TerminalEventSinks,
	TerminalSessionBundle,
	teardownParkedBundle,
} from "./session-bundle.ts";
import { loadTerminalSettings, type ResolvedTerminalSettings, TERMINAL_SETTINGS_DEFAULTS } from "./settings.ts";
import { TERMINAL_BASH_TOOL, TERMINAL_COMPANION_TOOLS } from "./shared.ts";
import { TerminalManifestWriter } from "./terminal-manifest.ts";
import { createPtyBashTool } from "./tools/bash.ts";
import { createBashInputTool } from "./tools/bash-input.ts";
import { createBashOutputTool } from "./tools/bash-output.ts";
import { createBashResizeTool } from "./tools/bash-resize.ts";
import type { TerminalToolContext } from "./tools/context.ts";
import { createKillBashTool } from "./tools/kill-bash.ts";
import {
	bindTerminalManifestWriter,
	createMonitorRestoreHandlers,
	createMonitorTool,
	unbindTerminalManifestWriter,
} from "./tools/monitor.ts";
import { intermediateWakeSubjects } from "./wake-budget.ts";

interface TerminalExtensionState {
	bundle: TerminalSessionBundle | null;
	settings: ResolvedTerminalSettings;
	notifier: TerminalNotifier | null;
	monitorNotifier: MonitorNotifier | null;
	statusTicker: MonitorStatusTicker;
	ctx: ExtensionContext | undefined;
	shellPath: string | undefined;
	steppedAside: boolean;
	noticeShown: boolean;
	/** Set only when this generation acquired the persistence lease (non-reload starts). */
	lease: { path: string; pid: number } | null;
	/** Manifest recorder; present only while this process owns the session's lease. */
	manifestWriter: TerminalManifestWriter | null;
	recordedBackgroundIds: Set<string>;
	backgroundMeta: Map<string, { id: string; description: string; startedAtMs: number; bounded: boolean }>;
	pendingDeliveries: Map<string, { id: string; key: string; description: string; startedAtMs: number; queuedAtMs: number }>;
	/** When the person last sent a message; a wait set before it no longer holds their turn open. */
	lastPersonInputAtMs: number;
}

function activePendingDeliveries(state: TerminalExtensionState, nowMs: number) {
	for (const [key, entry] of state.pendingDeliveries) {
		if (nowMs - entry.queuedAtMs >= PENDING_DELIVERY_TTL_MS) {
			state.pendingDeliveries.delete(key);
		}
	}
	return [...state.pendingDeliveries.values()];
}

function terminalNoticeKeyFromMessage(message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const record = message as { customType?: unknown; details?: { backgroundNoticeKey?: unknown; terminalSessionId?: unknown } };
	if (record.customType !== TERMINAL_NOTIFICATION_CUSTOM_TYPE) return undefined;
	if (typeof record.details?.backgroundNoticeKey === "string" && record.details.backgroundNoticeKey.trim()) {
		return record.details.backgroundNoticeKey.trim();
	}
	if (typeof record.details?.terminalSessionId === "string" && record.details.terminalSessionId.trim()) {
		return terminalBackgroundNoticeKey(record.details.terminalSessionId.trim());
	}
	return undefined;
}

export interface TerminalExtensionHost {
	readonly createSettingsManager?: (cwd: string) => SettingsManager;
	readonly getShellEnv?: () => NodeJS.ProcessEnv;
}

/** Tests and SDK callers may hand partial contexts without a session manager. */
function sessionKeyOf(ctx: ExtensionContext | undefined): string | undefined {
	return ctx?.sessionManager?.getSessionId?.();
}

/**
 * Per-session persistence dir for the terminal lease + manifest; undefined when the context
 * carries no durable session dir (SDK/in-memory sessions must not persist terminal state).
 */
function terminalStateDir(ctx: ExtensionContext | undefined): string | undefined {
	const sessionDir = ctx?.sessionManager?.getSessionDir?.();
	if (sessionDir === undefined || sessionDir.length === 0 || !isAbsolute(sessionDir)) return undefined;
	return join(sessionDir, "extensions", "terminal");
}

function createBundle(state: TerminalExtensionState): TerminalSessionBundle {
	return new TerminalSessionBundle({
		maxSessions: state.settings.maxSessions,
		scrollback: state.settings.scrollback,
	});
}

/** Sinks read the live instance state at call time, so notifier swaps need no re-bind. */
function bundleSinks(pi: ExtensionAPI, state: TerminalExtensionState): TerminalEventSinks {
	return {
		onMonitorEvent: (event) => state.monitorNotifier?.notifyEvent(event),
		onMonitorState: (snapshot) => {
			state.statusTicker.sync(snapshot);
			const payload = {
				activeCount: snapshot.length,
				monitors: snapshot.map((entry) => ({
					id: entry.id,
					description: entry.description,
					paused: entry.paused,
					startedAtMs: entry.startedAtMs,
				})),
			};
			pi.events?.emit(TERMINAL_MONITOR_STATE_EVENT, payload);
			pi.rpc?.emit(TERMINAL_MONITOR_STATE_EVENT, payload);
			pi.events?.emit(WAKE_SOURCE_STATE_EVENT, {
				source: "terminal-monitors",
				activeCount: snapshot.length,
				awaitedCount: state.settings.notify !== "off" && state.ctx?.model
					? snapshot.filter((entry) => !entry.persistent && !state.monitorNotifier?.hasReported(entry.id)).length : 0,
				monitors: snapshot.map((entry) => ({
					id: entry.id,
					description: entry.description,
					startedAtMs: entry.startedAtMs,
				})),
			});
			if (state.manifestWriter) void state.manifestWriter.observeMonitorState(snapshot);
		},
		onBackgroundState: (snapshot) => {
			const held = state.bundle?.heldBackgrounds() ?? [];
			pi.events?.emit(WAKE_SOURCE_STATE_EVENT, {
				source: "terminal-background-sessions",
				activeCount: snapshot.length,
				awaitedCount: state.settings.notify !== "off" && state.ctx?.model
					? held.length : 0,
				// run_in_background is also used for tests, not just servers. Give it the
				// same completion hold as one-shot runs rather than waking the model every minute.
				awaitedUntilMs: held.some(entry => entry.bounded) ? null
					: Math.max(0, ...held.map(entry => entry.startedAtMs + UNBOUNDED_BACKGROUND_HOLD_MS)),
				items: snapshot,
			});
			const writer = state.manifestWriter;
			if (!writer) return;
			for (const entry of snapshot) {
				if (state.recordedBackgroundIds.has(entry.id)) continue;
				state.recordedBackgroundIds.add(entry.id);
				void writer.recordBackgroundStart(entry.id, entry.description ?? entry.id, entry.startedAtMs);
			}
		},
		onBackgroundExit: (id, runtime) => {
			state.recordedBackgroundIds.delete(id);
			if (state.manifestWriter) void state.manifestWriter.recordBackgroundExit(id);
			const meta = state.backgroundMeta.get(id);
			state.backgroundMeta.delete(id);
			const sent = state.notifier?.notifyCompletion(id, runtime) ?? false;
			// Track waking completions in real Pi sessions until `message_start` commits them into a turn.
			// Model-less external MCP bridge sessions (`RUBATO_EXTERNAL_WAKE=1`) never emit `message_start`.
			if (sent && state.ctx?.model) {
				const nowMs = Date.now();
				const key = terminalBackgroundNoticeKey(id);
				state.pendingDeliveries.set(key, {
					id,
					key,
					description: meta?.description ?? id,
					startedAtMs: meta?.startedAtMs ?? nowMs,
					queuedAtMs: nowMs,
				});
			}
		},
	};
}

function buildToolContext(pi: ExtensionAPI, state: TerminalExtensionState, host: TerminalExtensionHost): TerminalToolContext {
	const requireBundle = (): TerminalSessionBundle => {
		// Lazily create a bundle so the tools work even when invoked directly (e.g. via the
		// SDK) before `session_start` initializes one. `session_start` replaces it with a
		// settings-configured bundle and tears down any earlier one.
		if (!state.bundle) {
			state.bundle = createBundle(state);
			state.bundle.bind(bundleSinks(pi, state));
		}
		return state.bundle;
	};
	return {
		get manager() {
			return requireBundle().manager;
		},
		get cwd() {
			return state.ctx?.cwd ?? process.cwd();
		},
		get shellPath() {
			return state.shellPath;
		},
		get defaultCols() {
			return state.settings.defaultCols;
		},
		get defaultRows() {
			return state.settings.defaultRows;
		},
		get timeoutAction() {
			return state.settings.timeoutAction;
		},
		get monitorRegistry() {
			return requireBundle().monitors;
		},
		get wakeBudget() {
			return requireBundle().wakeBudget;
		},
		getEnv: () => (host.getShellEnv ?? getShellEnv)(),
		getSessionContext: () => state.ctx,
		// Exit listeners registered before a reload reach the post-reload owner through the
		// shared bundle, so this must dispatch via the bundle, never the instance notifier.
		onBackgroundStart: (id: string, description: string, startedAtMs: number, bounded?: boolean) => {
			state.backgroundMeta.set(id, { id, description, startedAtMs, bounded: bounded === true });
			pi.events?.emit("rubato.background.started", { key: terminalBackgroundNoticeKey(id) });
			state.bundle?.notifyBackgroundStart(id, description, startedAtMs, bounded);
		},
		onBackgroundExit: (id: string, runtime: TerminalRuntimeSession) => {
			state.bundle?.notifyBackgroundExit(id, runtime);
		},
		onBackgroundConsumed: (id: string) => {
			state.backgroundMeta.delete(id);
			state.pendingDeliveries.delete(terminalBackgroundNoticeKey(id));
			state.notifier?.acknowledge(id);
			pi.events?.emit(BACKGROUND_NOTICE_CONSUMED_EVENT, {
				key: terminalBackgroundNoticeKey(id),
				customType: TERMINAL_NOTIFICATION_CUSTOM_TYPE,
				terminalSessionId: id,
			});
		},
		runningBackgroundIds: () => state.bundle?.heldBackgrounds().map((entry) => entry.id) ?? [],
		onMonitorRearmed: (id: string) => state.monitorNotifier?.rearm(id),
		onMonitorsResumed: (ids: readonly string[]) => state.monitorNotifier?.resume(ids),
	};
}

function shouldStepAside(ctx: ExtensionContext | undefined): boolean {
	return isAnthropicBashEnabled() && ctx?.model?.api === "anthropic-messages";
}

/**
 * Keep the tool surface consistent with anthropic-bash. When native Anthropic bash is active,
 * the provider replaces the PTY `bash` function, but the companions stay active because `monitor`
 * creates its own PTY session and bash_output/input/resize/kill operate on that shared registry.
 * Otherwise the PTY `bash` + companions are (re)activated. Re-evaluated on session_start AND
 * model_select.
 */
function syncToolset(pi: ExtensionAPI, state: TerminalExtensionState): void {
	const stepAside = shouldStepAside(state.ctx);
	const active = new Set(pi.getActiveTools());
	if (stepAside) {
		for (const companion of TERMINAL_COMPANION_TOOLS) active.add(companion);
		if (!state.noticeShown) {
			state.ctx?.ui.notify("native Anthropic bash active — monitor sessions remain available", "info");
			state.noticeShown = true;
		}
	} else {
		active.add(TERMINAL_BASH_TOOL);
		for (const companion of TERMINAL_COMPANION_TOOLS) active.add(companion);
		state.noticeShown = false;
	}
	state.steppedAside = stepAside;
	pi.setActiveTools([...active]);
}

/**
 * Send one model-visible terminal reminder; suppressed by notify `off` and in one-shot runs,
 * where a startup reminder would start a turn ahead of the run's own prompt.
 */
function sendTerminalReminder(pi: ExtensionAPI, state: TerminalExtensionState, sentence: string): void {
	if (state.ctx && NON_INTERACTIVE_MODES.has(state.ctx.mode)) return;
	getTerminalNotificationDelivery({
		sendMessage: (message, options) => pi.sendMessage(message, options),
		getContext: () => state.ctx,
		getMode: () => state.settings.notify,
	})?.send(`<system-reminder>${sentence}</system-reminder>`);
}

function clauseWithDescriptions(label: string, count: number, descriptions: readonly string[]): string {
	return descriptions.length > 0 ? `${label} ${count} (${descriptions.join(", ")})` : `${label} ${count}`;
}

/**
 * The ONE coalesced restore digest. Counts come from the restore orchestrator; descriptions
 * are attributed per manifest entry so the sentence stays a single message however many
 * monitors there are. Empty clauses are omitted; undefined when there is nothing to report.
 */
function restoreDigestSentence(digest: RestoreDigest): string | undefined {
	const clauses: string[] = [];
	if (digest.restored > 0)
		clauses.push(clauseWithDescriptions("restarted", digest.restored, digest.described.restored));
	if (digest.fired > 0)
		clauses.push(clauseWithDescriptions("already happened while down", digest.fired, digest.described.fired));
	if (digest.lost > 0) clauses.push(clauseWithDescriptions("lost", digest.lost, digest.described.lost));
	if (digest.expired > 0) clauses.push(`expired ${digest.expired}`);
	if (digest.muted > 0) clauses.push(`${digest.muted} still muted`);
	if (clauses.length === 0) return undefined;
	const restarted =
		digest.restored > 0
			? " Restarted watches keep their monitor ids and run their command again; output from the gap was not seen, so check what you were waiting for if it matters. Do not create a second watcher for them."
			: "";
	return `Terminal state after restart: ${clauses.join("; ")}.${restarted}`;
}

/**
 * Non-reload startup: acquire the persistence lease, then restore from the manifest and
 * deliver EXACTLY ONE coalesced digest. A live foreign holder keeps its lease and gets one
 * attached-elsewhere reminder; an unreadable manifest fails closed with one notice and no
 * restore attempt. Only the lease owner restarts watches and records manifest state, so two
 * processes never run the same watch. A one-shot run (print/json) restarts nothing: a watch
 * it brought back would hold the run open.
 */
async function adoptPersistedTerminalState(
	pi: ExtensionAPI,
	state: TerminalExtensionState,
	sessionKey: string,
	toolCtx: TerminalToolContext,
): Promise<void> {
	const ctx = state.ctx;
	const dir = terminalStateDir(ctx);
	if (dir === undefined || !ctx?.sessionManager) return;
	const lease = await acquireTerminalLease({ dir, encodedSessionId: sessionKey });
	if (!lease.acquired) {
		sendTerminalReminder(
			pi,
			state,
			`Terminal monitors for this session are attached in another live process (pid ${lease.holder.pid}); nothing was restored here.`,
		);
		return;
	}
	state.lease = { path: lease.path, pid: lease.pid };
	const writer = new TerminalManifestWriter({ session: ctx.sessionManager });
	state.manifestWriter = writer;
	state.recordedBackgroundIds.clear();
	bindTerminalManifestWriter(sessionKey, writer);

	const handlers = NON_INTERACTIVE_MODES.has(ctx.mode) ? stubRestoreHandlers : createMonitorRestoreHandlers(toolCtx);
	const digest = await restoreTerminalState({ manifest: writer.store, handlers });
	if (digest.storeError) {
		sendTerminalReminder(
			pi,
			state,
			"Terminal state after restart: the persisted terminal manifest is corrupt; nothing was restored here (fail closed).",
		);
		return;
	}
	if (!digest.found) return; // nothing was ever persisted for this session
	// What was not restarted must not be reported again by the next generation.
	await writer.commit();
	const sentence = restoreDigestSentence(digest);
	if (sentence !== undefined) sendTerminalReminder(pi, state, sentence);
}

/** Detach the manifest recorder without writing (a reload keeps live state instead). */
function detachManifestWriter(state: TerminalExtensionState, sessionKey: string | undefined): void {
	state.manifestWriter = null;
	state.recordedBackgroundIds.clear();
	if (sessionKey !== undefined) unbindTerminalManifestWriter(sessionKey);
}

function collectManifestWakeCounts(state: TerminalExtensionState): Map<string, number> {
	const counts = new Map<string, number>();
	const bundle = state.bundle;
	if (!bundle) return counts;
	for (const entry of bundle.monitors.snapshot()) {
		const runtime = bundle.manager.get(entry.id);
		counts.set(entry.monitorId, bundle.wakeBudget.spent(intermediateWakeSubjects(runtime, entry.id)));
	}
	return counts;
}

function syncManifestWakeCounts(state: TerminalExtensionState): Promise<void> {
	const writer = state.manifestWriter;
	if (!writer) return Promise.resolve();
	return writer.recordWakeCounts(collectManifestWakeCounts(state));
}

/**
 * Shutdown view of the manifest: recordShutdown absorbs pending checkpoints, marks every
 * live monitor `suspended`, and persists in one write. Detach FIRST so bundle teardown's
 * empty-registry sync cannot touch the recorder afterwards.
 */
async function suspendAndFlushManifest(state: TerminalExtensionState, sessionKey: string): Promise<void> {
	const wakeCounts = collectManifestWakeCounts(state);
	const writer = state.manifestWriter;
	detachManifestWriter(state, sessionKey);
	if (writer) {
		await writer.recordWakeCounts(wakeCounts);
		await writer.recordShutdown();
	}
}

export function registerTerminalExtension(pi: ExtensionAPI, host: TerminalExtensionHost = {}): void {
	const state: TerminalExtensionState = {
		bundle: null,
		settings: TERMINAL_SETTINGS_DEFAULTS,
		notifier: null,
		monitorNotifier: null,
		statusTicker: new MonitorStatusTicker({
			render: (status) => {
				const ctx = state.ctx;
				ctx?.ui.setStatus(
					MONITOR_STATUS_KEY,
					status === undefined || ctx.mode !== "tui"
						? status
						: ctx.ui.theme.bg("selectedBg", ctx.ui.theme.fg("text", status)),
				);
			},
		}),
		ctx: undefined,
		shellPath: undefined,
		steppedAside: false,
		noticeShown: false,
		lease: null,
		manifestWriter: null,
		recordedBackgroundIds: new Set(),
		backgroundMeta: new Map(),
		pendingDeliveries: new Map(),
		lastPersonInputAtMs: 0,
	};
	const toolCtx = buildToolContext(pi, state, host);

	pi.registerTool(createPtyBashTool(toolCtx));
	pi.registerTool(createBashOutputTool(toolCtx));
	pi.registerTool(createBashInputTool(toolCtx));
	pi.registerTool(createBashResizeTool(toolCtx));
	pi.registerTool(createKillBashTool(toolCtx));
	pi.registerTool(createMonitorTool(toolCtx));

	/** What may still wake the agent; an overtaken wait ends without a wake, so it is left out. */
	const heldWork = () => {
		const delivers =
			state.notifier !== null &&
			getTerminalNotificationDelivery({
				sendMessage: () => {},
				getContext: () => state.ctx,
				getMode: () => state.settings.notify,
			}) !== undefined;
		return {
			delivers,
			backgrounds: (state.bundle?.heldBackgrounds() ?? []).filter(
				(entry) => state.bundle?.manager.get(entry.id)?.waitOvertaken !== true,
			),
			monitors: (state.bundle?.monitors.snapshot() ?? [])
				.filter((entry) => state.bundle?.manager.get(entry.id)?.waitOvertaken !== true)
				.map((entry) => ({
					id: entry.id,
					startedAtMs: entry.startedAtMs,
					persistent: entry.persistent === true,
					reported: state.monitorNotifier?.hasReported(entry.id) ?? false,
					description: entry.description,
				})),
		};
	};
	pi.rpc?.handle(TERMINAL_PENDING_WORK_REQUEST, () => {
		const nowMs = Date.now();
		return terminalPendingWork({
			...heldWork(),
			queuedMonitorEvents: state.monitorNotifier?.hasQueuedEvents() ?? false,
			pendingDeliveries: activePendingDeliveries(state, nowMs).length,
			nowMs,
		});
	});
	pi.rpc?.handle(TERMINAL_AWAITED_WAKES_REQUEST, () => ({
		items: terminalAwaitedWakes({
			...heldWork(),
			pendingDeliveries: activePendingDeliveries(state, Date.now()),
			setSinceMs: state.lastPersonInputAtMs,
		}),
	}));
	pi.rpc?.handle(TERMINAL_CLEAR_PERSISTED_REQUEST, async () => {
		const writer = state.manifestWriter;
		const sessionKey = sessionKeyOf(state.ctx);
		detachManifestWriter(state, sessionKey);
		if (writer) await writer.clear();
		return { cleared: true };
	});

	pi.on("session_start", async (event, ctx) => {
		state.ctx = ctx;
		const settingsManager = host.createSettingsManager?.(ctx.cwd) ?? SettingsManager.create(ctx.cwd);
		state.settings = loadTerminalSettings(settingsManager);
		state.shellPath = settingsManager.getShellPath();
		state.monitorNotifier?.dispose();
		state.monitorNotifier = null;
		state.notifier = null;
		const sessionKey = sessionKeyOf(ctx);
		if (event.reason === "reload") {
			const claimed = sessionKey === undefined ? undefined : claimParkedBundle(sessionKey);
			if (claimed) {
				await state.bundle?.teardown();
				state.bundle = claimed;
			}
		} else {
			if (sessionKey !== undefined) await teardownParkedBundle(sessionKey);
			await state.bundle?.teardown();
			state.bundle = createBundle(state);
		}
		state.bundle ??= createBundle(state);
		state.notifier = new TerminalNotifier({
			sendMessage: (message, options) => pi.sendMessage(message, options),
			getContext: () => state.ctx,
			getMode: () => state.settings.notify,
			wakeBudget: state.bundle.wakeBudget,
		});
		state.monitorNotifier = new MonitorNotifier({
			sendMessage: (message, options) => pi.sendMessage(message, options),
			getContext: () => state.ctx,
			getMode: () => state.settings.notify,
			getSettings: () => state.settings.monitor,
			pauseMonitors: (ids) => state.bundle?.monitors.pause(ids) ?? [],
			getRuntime: (id) => state.bundle?.manager.get(id) ?? undefined,
			wakeBudget: state.bundle.wakeBudget,
			onDelivery: () => {
				void syncManifestWakeCounts(state);
				if (state.bundle) bundleSinks(pi, state).onMonitorState(state.bundle.monitors.snapshot());
			},
		});
		state.bundle.bind(bundleSinks(pi, state));
		if (event.reason === "reload") {
			// Park/claim and the lease stay untouched: the same pid keeps holding it. The
			// reload generation only rebinds the recorder so manifest coverage continues.
			if (sessionKey !== undefined && terminalStateDir(ctx) !== undefined) {
				const writer = new TerminalManifestWriter({ session: ctx.sessionManager });
				state.manifestWriter = writer;
				state.recordedBackgroundIds.clear();
				bindTerminalManifestWriter(sessionKey, writer);
			}
		} else if (sessionKey !== undefined) {
			await adoptPersistedTerminalState(pi, state, sessionKey, toolCtx);
		}
		syncToolset(pi, state);
	});

	pi.on("model_select", async (event, ctx) => {
		state.ctx = { ...ctx, model: event.model };
		syncToolset(pi, state);
	});

	pi.on("input", (event) => {
		if (event.source === "extension") return;
		state.lastPersonInputAtMs = Date.now();
		state.monitorNotifier?.notePersonInput();
		void state.manifestWriter?.resetWakeCounts();
		const resumed = state.bundle?.monitors.resume() ?? [];
		if (resumed.length > 0) state.monitorNotifier?.resume(resumed.map((monitor) => monitor.id));
	});

	pi.on("message_start", (event) => {
		const key = terminalNoticeKeyFromMessage(event?.message);
		if (key !== undefined) state.pendingDeliveries.delete(key);
	});

	pi.on("session_abort", () => {
		state.pendingDeliveries.clear();
	});

	// The terminal tools describe themselves in their schemas; no prompt section is added.

	pi.on("session_shutdown", async (event, ctx) => {
		state.monitorNotifier?.dispose();
		state.monitorNotifier = null;
		state.notifier = null;
		state.statusTicker.stop();
		state.pendingDeliveries.clear();
		const sessionKey = sessionKeyOf(ctx) ?? sessionKeyOf(state.ctx);
		if (event.reason === "reload" && state.bundle && sessionKey !== undefined) {
			// Keep state.bundle referenced: exit listeners captured by this instance's tool
			// context still route through the shared bundle after the new owner claims it.
			// The lease is deliberately NOT released: the same pid keeps it across the reload.
			detachManifestWriter(state, sessionKey);
			state.bundle.park();
			await parkBundle(sessionKey, state.bundle);
			return;
		}
		state.backgroundMeta.clear();
		if (sessionKey !== undefined) await suspendAndFlushManifest(state, sessionKey);
		const lease = state.lease;
		state.lease = null;
		if (lease !== null) {
			await releaseTerminalLease(lease);
		} else if (sessionKey !== undefined) {
			const dir = terminalStateDir(ctx) ?? terminalStateDir(state.ctx);
			// A reload generation inherits the pre-reload lease without re-acquiring it;
			// releasing by (path, own pid) removes exactly that file and no foreign holder's.
			if (dir !== undefined) {
				await releaseTerminalLease({
					path: join(dir, `${encodedSessionId(sessionKey)}.lease`),
					pid: process.pid,
				});
			}
		}
		const bundle = state.bundle;
		state.bundle = null;
		await bundle?.teardown();
		if (sessionKey !== undefined) await teardownParkedBundle(sessionKey);
	});
}

export default registerTerminalExtension;
