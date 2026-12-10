import { StringEnum } from "../host-sdk.ts";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { type Static, Type } from "typebox";
import { APPROVED_MONITOR_PARENT } from "../monitor-permission.ts";
import { MonitorRegistry } from "../monitor-registry.ts";
import type { RestoreHandlers, RestoreOutcome } from "../restore.ts";
import type { TerminalRuntimeSession } from "../runtime-session.ts";
import { DEFAULT_COLS, DEFAULT_ROWS, TERMINAL_MONITOR_TOOL } from "../shared.ts";
import type { ManifestMonitor, MonitorRegistration, TerminalManifestWriter } from "../terminal-manifest.ts";
import { INTERMEDIATE_WAKE_LIMIT, intermediateWakeSubjects, MAX_GRANTED_WAKE_LIMIT } from "../wake-budget.ts";
import {
	errorResult,
	overtakenWaitNote,
	resolveTerminalId,
	runningBackgroundSessions,
	type TerminalToolContext,
	type TerminalToolResult,
	textResult,
} from "./context.ts";
import { renderMonitorCall } from "./render.ts";
import { findSameWatch } from "./same-watch.ts";
import { classifySleepWait } from "./sleep-wait.ts";
import { spawnCommandSession } from "./spawn.ts";

export const DEFAULT_MONITOR_TIMEOUT_MS = 300_000;
export const MAX_MONITOR_TIMEOUT_MS = 3_600_000;

/**
 * One flat object schema, no top-level union: several provider payload paths
 * (e.g. Anthropic's legacy input_schema conversion) rebuild tool schemas from
 * top-level `properties` only, so a root anyOf would reach the model as an
 * empty schema. Branch requirements are enforced at runtime in `execute`.
 */
export const monitorSchema = Type.Object({
	action: Type.Optional(
		StringEnum(["create", "rearm"] as const, {
			description:
				"Defaults to create. rearm resumes delivery but does not refill the intermediate wake limit; only new user input does. rearm with bash_id and max_wakes raises that watch's limit.",
		}),
	),
	description: Type.Optional(
		Type.String({
			minLength: 1,
			maxLength: 200,
			description: "Create (required): specific label shown with every event, e.g. 'errors in deploy.log'.",
		}),
	),
	command: Type.Optional(
		Type.String({
			description:
				"Create, command branch (XOR path): shell command to run and watch in a PTY-backed monitor session.",
		}),
	),
	path: Type.Optional(
		Type.String({
			minLength: 1,
			description:
				"Create, file branch (XOR command): one regular file to watch natively, whose parent directory must already exist; takes no filter and no persistent.",
		}),
	),
	event: Type.Optional(
		StringEnum(["create", "modify"] as const, {
			description: "File branch only: which file event fires the watch (defaults to create).",
		}),
	),
	filter: Type.Optional(
		Type.String({ description: "Only PTY output lines matching this regex become monitor events." }),
	),
	timeout_ms: Type.Optional(
		Type.Number({
			minimum: 1,
			maximum: MAX_MONITOR_TIMEOUT_MS,
			description: "Watcher deadline in milliseconds (default 300000; ignored by persistent monitors).",
		}),
	),
	persistent: Type.Optional(
		Type.Boolean({ description: "Keep watching until the command exits or kill_bash stops its bash_id." }),
	),
	max_wakes: Type.Optional(
		Type.Number({
			minimum: INTERMEDIATE_WAKE_LIMIT,
			maximum: MAX_GRANTED_WAKE_LIMIT,
			description: `Command branch: how many event batches may wake you before this watch goes quiet until the user next speaks (default ${INTERMEDIATE_WAKE_LIMIT}, at most ${MAX_GRANTED_WAKE_LIMIT}). Raise it only for an external stream you must answer as each event arrives, such as a chat room or an order's status; never for progress of your own build, test or deploy, whose completion already wakes you.`,
		}),
	),
	bash_id: Type.Optional(
		Type.String({ description: "Rearm: paused monitor id (mon_ or bash_id) to resume; omit for all paused." }),
	),
});
export type MonitorInput = Static<typeof monitorSchema>;

type MonitorCreateInput = MonitorInput & { description: string; command: string };
type FileMonitorCreateInput = MonitorInput & { description: string; path: string };

function isFileCreateInput(input: MonitorInput): input is FileMonitorCreateInput {
	return (
		typeof input.description === "string" &&
		input.description.length > 0 &&
		typeof input.path === "string" &&
		input.path.length > 0
	);
}

function isCreateInput(input: MonitorInput): input is MonitorCreateInput {
	return (
		typeof input.description === "string" &&
		input.description.length > 0 &&
		typeof input.command === "string" &&
		input.command.length > 0
	);
}

function resolveDimension(value: number | undefined, fallback: number): number {
	if (value === undefined || !Number.isFinite(value) || value < 1) return fallback;
	return Math.trunc(value);
}

function resolveTimeoutMs(value: number | undefined): number {
	const timeout = value ?? DEFAULT_MONITOR_TIMEOUT_MS;
	return Math.min(Math.max(Math.trunc(timeout), 1), MAX_MONITOR_TIMEOUT_MS);
}

function compileFilter(filter: string | undefined): RegExp | undefined {
	if (filter === undefined) return undefined;
	return new RegExp(filter);
}

/** Record a watch's raised allowance against the job it watches; returns the granted limit. */
function grantWakes(
	ctx: TerminalToolContext,
	runtime: TerminalRuntimeSession,
	id: string,
	requested: number,
): number | undefined {
	return ctx.wakeBudget?.grant(intermediateWakeSubjects(runtime, id), requested);
}

function wakeAllowanceNote(granted: number | undefined): string {
	return granted === undefined
		? ""
		: `\nThis watch may wake you up to ${granted} times before going quiet until the user next speaks; its exit still wakes you.`;
}

async function createMonitor(
	ctx: TerminalToolContext,
	registry: MonitorRegistry,
	input: MonitorCreateInput,
	execCtx: { cwd?: string } | undefined,
	restoreAs?: { readonly monitorId: string; readonly wakeCount?: number; readonly deliveryPaused?: boolean },
): Promise<TerminalToolResult> {
	let filter: RegExp | undefined;
	try {
		filter = compileFilter(input.filter);
	} catch {
		return errorResult(`Invalid monitor filter regex: ${input.filter}`);
	}
	const sleepWait = classifySleepWait(input.command);
	if (sleepWait && input.max_wakes !== undefined) {
		return errorResult(
			"max_wakes is for external event streams. This command is a sleep-wait on your own work, whose completion already wakes you; drop max_wakes.",
		);
	}

	const cwd = execCtx?.cwd ?? ctx.cwd;
	const persistent = input.persistent === true;
	const watches = registry.liveCommandWatches();
	const same = findSameWatch(watches, { command: input.command, cwd, filter, persistent });
	if (same) {
		// Asking again means the agent wants this watch's next events, including how it ends.
		if (same.paused) registry.rearm(same.id);
		ctx.onMonitorRearmed?.(same.id);
		const granted = input.max_wakes === undefined ? undefined : grantWakes(ctx, same.runtime, same.id, input.max_wakes);
		if (granted !== undefined) recordWakeGrant(manifestSessionKey(ctx), same.monitorId, granted);
		return textResult(
			`Monitor already watching this command with ID: ${same.monitorId}; reusing it with its original description and remaining deadline; no second watcher started.${wakeAllowanceNote(granted)}`,
			{ details: { monitor_id: same.monitorId, bash_id: same.id, monitor: true, reused: true } },
		);
	}
	const { id, runtime } = await spawnCommandSession(ctx, {
		command: input.command,
		cols: resolveDimension(undefined, ctx.defaultCols || DEFAULT_COLS),
		rows: resolveDimension(undefined, ctx.defaultRows || DEFAULT_ROWS),
		cwd: execCtx?.cwd,
		...(persistent ? {} : { timeoutMs: resolveTimeoutMs(input.timeout_ms) }),
	});
	const waitingOn = sleepWait ? runningBackgroundSessions(ctx) : [];
	if (sleepWait) runtime.waitingOn = waitingOn.map((entry) => entry.runtime);
	ctx.onMonitorRearmed?.(id);
	const monitorId = registry.register({
		id,
		...(restoreAs ? { monitorId: restoreAs.monitorId } : {}),
		description: input.description,
		runtime,
		filter,
		persistent,
	});
	ctx.manager.bindMonitorId(monitorId, id);
	const granted = input.max_wakes === undefined ? undefined : grantWakes(ctx, runtime, id, input.max_wakes);
	const restoredWakeCount =
		restoreAs?.wakeCount !== undefined && Number.isFinite(restoreAs.wakeCount)
			? Math.max(0, Math.trunc(restoreAs.wakeCount))
			: 0;
	if (restoredWakeCount > 0) {
		ctx.wakeBudget?.restoreSpent(intermediateWakeSubjects(runtime, id), restoredWakeCount);
	}
	const currentWakeCount = Math.max(
		restoredWakeCount,
		ctx.wakeBudget?.spent(intermediateWakeSubjects(runtime, id)) ?? 0,
	);
	if (restoreAs?.deliveryPaused) registry.pause([id]);
	// The tool call site is the only place the branch inputs (command, persistent, filter)
	// live; hand the captured spec to the session's manifest writer for durable recording.
	handMonitorSpec(manifestSessionKey(ctx), {
		monitorId,
		spec: {
			kind: "command",
			description: input.description,
			command: input.command,
			filter: input.filter,
			cwd: runtime.spawned?.cwd ?? execCtx?.cwd,
			persistent: input.persistent === true,
			...(granted !== undefined ? { maxWakes: granted } : {}),
		},
		...(currentWakeCount > 0 ? { wakeCount: currentWakeCount } : {}),
		...(restoreAs?.deliveryPaused ? { deliveryPaused: true } : {}),
	});
	const note = waitingOn.length > 0 ? `\n${overtakenWaitNote(waitingOn)}` : "";
	return textResult(`Monitor started with ID: ${monitorId}${note}${wakeAllowanceNote(granted)}`, {
		details: { monitor_id: monitorId, bash_id: id, monitor: true },
	});
}

/** Build the PTY-backed monitor tool. Monitor handles share TerminalManager's bash_N namespace. */
const manifestWriters = new Map<string, TerminalManifestWriter>();

/** Bind the session's manifest writer so monitor tool calls can hand it specs captured at the call site. */
export function bindTerminalManifestWriter(sessionId: string, writer: TerminalManifestWriter): void {
	manifestWriters.set(sessionId, writer);
}

export function unbindTerminalManifestWriter(sessionId: string): void {
	manifestWriters.delete(sessionId);
}

/** The durability session key for a tool context: the agent session id, when the context carries one. */
function manifestSessionKey(ctx: TerminalToolContext): string | undefined {
	return ctx.getSessionContext?.()?.sessionManager?.getSessionId?.();
}

/** Hand a spec captured at the monitor tool call site to the session's bound writer, if any. */
function handMonitorSpec(sessionKey: string | undefined, registration: MonitorRegistration): void {
	const writer = sessionKey === undefined ? undefined : manifestWriters.get(sessionKey);
	void writer?.recordRegister(registration);
}

function recordWakeGrant(sessionKey: string | undefined, monitorId: string, maxWakes: number): void {
	const writer = sessionKey === undefined ? undefined : manifestWriters.get(sessionKey);
	void writer?.recordWakeGrant(monitorId, maxWakes);
}

/** Whether a watched file changed in a way the restored watch could no longer see. */
async function firedWhileDown(monitor: ManifestMonitor, downSinceMs: number): Promise<boolean> {
	if (monitor.path === undefined) return false;
	const info = await stat(resolve(monitor.cwd ?? "/", monitor.path)).catch(() => undefined);
	if (monitor.event === "create") return info !== undefined;
	if (info === undefined) return false;
	const checkpoint = monitor.lastCheckpoint;
	if (checkpoint !== null)
		return checkpoint.mtimeMs !== info.mtimeMs || checkpoint.size !== info.size || checkpoint.ino !== info.ino;
	return info.mtimeMs > downSinceMs;
}

/**
 * Bring persisted watches back after a restart under their original "mon_" ids. A persistent
 * command watch is restarted with its command, filter, cwd and granted wakes; its output during
 * the gap is gone, so the command's own cursor (or a fresh read) decides what it reports next.
 * A file watch resumes for what is left of its deadline, or reports `fired` when the file
 * already appeared or changed while nothing watched it.
 */
export function createMonitorRestoreHandlers(ctx: TerminalToolContext): RestoreHandlers {
	const outcomeOf = (result: TerminalToolResult): RestoreOutcome => (result.isError ? "lost" : "restored");
	return {
		"restartable-command": async (monitor) => {
			const registry = ctx.monitorRegistry;
			if (!registry || monitor.command === undefined) return { outcome: "lost" };
			try {
				const input = {
					description: monitor.description,
					command: monitor.command,
					persistent: true,
					...(monitor.filter !== undefined ? { filter: monitor.filter } : {}),
					...(monitor.maxWakes !== undefined ? { max_wakes: monitor.maxWakes } : {}),
				};
				const execCtx = monitor.cwd !== undefined ? { cwd: monitor.cwd } : undefined;
				return {
					outcome: outcomeOf(
						await createMonitor(ctx, registry, input, execCtx, {
							monitorId: monitor.monitorId,
							wakeCount: monitor.wakeCount,
							deliveryPaused: monitor.deliveryPaused,
						}),
					),
				};
			} catch {
				return { outcome: "lost" };
			}
		},
		"checkpointed-file": async (monitor, { nowMs, downSinceMs }) => {
			const registry = ctx.monitorRegistry;
			if (!registry || monitor.path === undefined || monitor.cwd === undefined || monitor.expiresAt === null)
				return { outcome: "lost" };
			if (await firedWhileDown(monitor, downSinceMs)) return { outcome: "fired" };
			const event = monitor.event ?? "create";
			const timeoutMs = Math.max(1, monitor.expiresAt - nowMs);
			try {
				const { id, monitorId } = await registry.registerFile({
					monitorId: monitor.monitorId,
					description: monitor.description,
					path: monitor.path,
					event,
					timeoutMs,
					cwd: monitor.cwd,
					...(monitor.approvedParent !== undefined ? { approvedParent: monitor.approvedParent } : {}),
				});
				ctx.manager.bindMonitorId(monitorId, id);
				handMonitorSpec(manifestSessionKey(ctx), {
					monitorId,
					spec: {
						kind: "file",
						description: monitor.description,
						path: monitor.path,
						event,
						timeoutMs,
						cwd: monitor.cwd,
						...(monitor.approvedParent !== undefined ? { approvedParent: monitor.approvedParent } : {}),
					},
				});
				return { outcome: "restored" };
			} catch {
				return { outcome: "lost" };
			}
		},
	};
}

export function createMonitorTool(ctx: TerminalToolContext) {
	let fallbackRegistry: MonitorRegistry | undefined;
	const getRegistry = (): MonitorRegistry => {
		const sessionRegistry = ctx.monitorRegistry;
		if (sessionRegistry) return sessionRegistry;
		fallbackRegistry ??= new MonitorRegistry((event) => ctx.onMonitorEvent?.(event));
		return fallbackRegistry;
	};
	return {
		name: TERMINAL_MONITOR_TOOL,
		label: "monitor",
		description:
			"Subscribe to a change instead of polling. Pass command XOR path, never both: command watches a PTY session, where newline-terminated output lines (stderr merged) that match filter arrive as injected events while you keep working and command exit always delivers a summary event; path natively watches one file and fires once: create (the default) fires only when the file appears after registration, so watch a file that already exists with event modify. The path branch takes no filter and no persistent. Identical consecutive line-only update batches are deduped, so a watcher reprinting unchanged status does not re-wake the session. Returns a bash_id immediately; peek with bash_output, stop with kill_bash.",
		promptSnippet:
			"Subscribe to a command's output or a file's create/modify event as injected events instead of polling",
		promptGuidelines: [
			"Waiting on ordinary external state (CI checks, builds, log patterns, deploys) means a monitor, never a foreground sleep/poll loop.",
			"Never monitor a delegate's or teammate's progress: its transcript, task state, logs, and result-file create/modify are not a completion signal. The runtime already sends the completion (with its result file path), the failure, or the permission notification, and a team lead gets one aggregate wake when the run's assigned board work is closed.",
			'Outside delegation, waiting for one file to appear or change is the path branch: `monitor({ description, path, event? })` beats wrapping `test -f` in a shell poll loop; a file that already exists needs `event: "modify"`, since `create` only fires on appearance, and registration needs the parent directory to exist already — when the run creates that directory too, use the `command` branch instead.',
			"Shape the command for the events you need: one-shot gate = `until <cond>; do sleep 1; done; printf 'READY\\n'` with filter ^READY$; stream = `tail -n 0 -F <log> | grep --line-buffered <pat>` with persistent: true, then kill_bash.",
			"Sleep loops belong INSIDE the monitor command, never in your turn: about to sleep, re-poll bash_output, or foreground-block on a long command means register a monitor and keep working.",
		],
		parameters: monitorSchema,
		renderCall: renderMonitorCall,
		async execute(
			_toolCallId: string,
			input: MonitorInput,
			_signal?: AbortSignal,
			_onUpdate?: undefined,
			execCtx?: { cwd?: string },
		): Promise<TerminalToolResult> {
			const registry = getRegistry();
			if (input.action === "rearm") {
				if (input.max_wakes !== undefined) {
					if (input.bash_id === undefined || input.bash_id.length === 0)
						return errorResult("Raising max_wakes needs the bash_id of the one watch it applies to.");
					const bashId = resolveTerminalId(ctx.manager, input.bash_id);
					const watch = registry.liveCommandWatches().find((entry) => entry.id === bashId);
					if (!watch) return errorResult(`No active command monitor found with id: ${bashId}`);
					if (watch.runtime.waitingOn !== undefined)
						return errorResult(
							"max_wakes is for external event streams. This monitor is a sleep-wait on your own work, whose completion already wakes you.",
						);
					const granted = grantWakes(ctx, watch.runtime, watch.id, input.max_wakes);
					if (granted !== undefined) recordWakeGrant(manifestSessionKey(ctx), watch.monitorId, granted);
					const dropped = registry.mutedDropped(bashId);
					const resumed = watch.paused && registry.rearm(bashId) === "rearmed";
					if (resumed) ctx.onMonitorRearmed?.(bashId);
					const state = resumed
						? dropped > 0
							? ` and re-armed (${dropped} line(s) dropped while muted)`
							: " and re-armed"
						: "";
					return textResult(`Monitor ${bashId} allowance raised${state}.${wakeAllowanceNote(granted)}`);
				}
				if (input.bash_id === undefined || input.bash_id.length === 0) {
					const resumed = registry.resume();
					if (resumed.length === 0) return textResult("No paused monitors to re-arm.");
					ctx.onMonitorsResumed?.(resumed.map((monitor) => monitor.id));
					const total = resumed.reduce((sum, monitor) => sum + monitor.mutedDropped, 0);
					return textResult(
						total > 0
							? `Re-armed ${resumed.length} paused monitor(s) (${total} line(s) dropped while muted).`
							: `Re-armed ${resumed.length} paused monitor(s).`,
					);
				}
				const bashId = resolveTerminalId(ctx.manager, input.bash_id);
				const dropped = registry.mutedDropped(bashId);
				const outcome = registry.rearm(bashId);
				if (outcome === "not_found") return errorResult(`No active monitor found with id: ${bashId}`);
				if (outcome === "not_paused") return textResult(`Monitor ${bashId} is not paused; no action taken.`);
				ctx.onMonitorRearmed?.(bashId);
				return textResult(
					dropped > 0
						? `Monitor ${bashId} re-armed (${dropped} line(s) dropped while muted).`
						: `Monitor ${bashId} re-armed.`,
				);
			}
			const fileInput = isFileCreateInput(input);
			const commandInput = isCreateInput(input);
			if (fileInput && commandInput) return errorResult("monitor accepts either command or path, not both.");
			if (fileInput) {
				if (input.filter !== undefined || input.persistent || input.max_wakes !== undefined)
					return errorResult("Native file monitors do not support filter, persistent or max_wakes.");
				if (!ctx.monitorRegistry)
					return errorResult("Native file monitors require a lifecycle-owned monitor registry.");
				try {
					const approvedParent = (input as Record<string | symbol, unknown>)[APPROVED_MONITOR_PARENT] as
						| string
						| undefined;
					const { id, monitorId } = await ctx.monitorRegistry.registerFile({
						description: input.description,
						path: input.path,
						event: input.event ?? "create",
						timeoutMs: resolveTimeoutMs(input.timeout_ms),
						cwd: execCtx?.cwd ?? ctx.cwd,
						...(approvedParent !== undefined ? { approvedParent } : {}),
					});
					ctx.manager.bindMonitorId(monitorId, id);
					// Same spec capture as the command branch: durability inputs live only here.
					handMonitorSpec(manifestSessionKey(ctx), {
						monitorId,
						spec: {
							kind: "file",
							description: input.description,
							path: input.path,
							event: input.event ?? "create",
							timeoutMs: resolveTimeoutMs(input.timeout_ms),
							cwd: execCtx?.cwd ?? ctx.cwd,
							...(approvedParent !== undefined ? { approvedParent } : {}),
						},
					});
					return textResult(`Monitor started with ID: ${monitorId}`, {
						details: { monitor_id: monitorId, bash_id: id, monitor: true },
					});
				} catch (error) {
					return errorResult(error instanceof Error ? error.message : String(error));
				}
			}
			if (!commandInput) return errorResult("monitor requires description and command or path to start a watcher.");
			return createMonitor(ctx, registry, input, execCtx);
		},
	};
}
