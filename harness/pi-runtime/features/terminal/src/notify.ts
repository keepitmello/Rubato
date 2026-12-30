import type { ExtensionContext } from "./host-sdk.ts";
import { sanitizeTerminalOutput } from "./output-format.ts";
import type { TerminalRuntimeSession } from "./runtime-session.ts";
import type { NotifyMode } from "./settings.ts";
import { describeExit } from "./tools/spawn.ts";
import { IntermediateWakeBudget, intermediateWakeSubjects, WAKE_LIMIT_NOTICE } from "./wake-budget.ts";

/**
 * One-shot runs. Completions still wake them: the run stays alive while terminal work is
 * pending (`rubato.terminal.pending-work`), so the wake arrives as a follow-up turn.
 */
export const NON_INTERACTIVE_MODES = new Set(["print", "json"]);
export const TERMINAL_NOTIFICATION_CUSTOM_TYPE = "senpi-terminal:notification";
/** Extension event fired when the agent already read a finished background job's result. */
export const BACKGROUND_NOTICE_CONSUMED_EVENT = "rubato.background.consumed";

/** Stable key shared between a terminal completion notice and its consumption event. */
export function terminalBackgroundNoticeKey(id: string): string {
	return `terminal:${id}`;
}

export interface TerminalNotificationDetails {
	readonly terminalSessionId?: string;
	readonly backgroundNoticeKey?: string;
}

export interface TerminalNotifierDeps {
	/** Deliver a model-visible notification without rendering synthetic user input. */
	readonly sendMessage: (
		message: {
			customType: string;
			content: string;
			display: boolean;
			details?: TerminalNotificationDetails;
		},
		options: { triggerTurn: boolean; deliverAs: "steer" | "followUp" },
	) => void;
	readonly getContext: () => ExtensionContext | undefined;
	readonly getMode: () => NotifyMode;
	readonly wakeBudget?: IntermediateWakeBudget;
}

/** Max chars of sanitized final output embedded in a completion notification; bash_output reads the rest. */
export const NOTICE_TAIL_MAX_CHARS = 600;

export interface TerminalNotificationDelivery {
	/** `quiet` records the notice in the conversation without starting a turn; the next turn reads it. */
	readonly send: (
		content: string,
		options?: {
			readonly forceWake?: boolean;
			readonly quiet?: boolean;
			readonly details?: TerminalNotificationDetails;
		},
	) => void;
}

/** Shared terminal-notification guard and notify-mode mapping. */
export function getTerminalNotificationDelivery(
	deps: TerminalNotifierDeps,
	customType = TERMINAL_NOTIFICATION_CUSTOM_TYPE,
): TerminalNotificationDelivery | undefined {
	const mode = deps.getMode();
	if (mode === "off") return undefined;
	const ctx = deps.getContext();
	if (!ctx || (!ctx.model && process.env.RUBATO_EXTERNAL_WAKE !== "1")) return undefined;
	return {
		send: (content, options) =>
			deps.sendMessage(
				{
					customType,
					content,
					display: false,
					...(options?.details === undefined ? {} : { details: options.details }),
				},
				{
					triggerTurn: options?.quiet !== true,
					deliverAs: mode === "wake" || options?.forceWake === true ? "steer" : "followUp",
				},
			),
	};
}

function buildNotice(id: string, runtime: TerminalRuntimeSession): string {
	const status = describeExit(runtime) ?? "exited";
	const code = runtime.exitResult?.exitCode;
	const codeText = code === null || code === undefined ? "" : ` (exit code ${code})`;
	const tail = sanitizeTerminalOutput(runtime.fullOutput()).trimEnd();
	let tailSection = "";
	if (tail.length > 0) {
		const truncated = tail.length > NOTICE_TAIL_MAX_CHARS;
		const shown = truncated ? tail.slice(tail.length - NOTICE_TAIL_MAX_CHARS) : tail;
		const note = truncated
			? `\n[last ${NOTICE_TAIL_MAX_CHARS} chars; bash_output reads more]`
			: "";
		tailSection = `\nFinal output:\n${shown}${note}`;
	}
	return `<system-reminder>Background terminal session ${id} finished: ${status}${codeText}.${tailSection}</system-reminder>`;
}

/**
 * Notifies the agent once when a background session completes.
 *
 * Guards (todo 23): never wakes without an active model (would spin an auth-less turn);
 * `notify:"off"` suppresses entirely; each session id fires at most once. `wake` steers
 * immediately; `next-turn` queues a follow-up. One-shot runs are woken too: they stay alive
 * until this completion has been delivered.
 */
export class TerminalNotifier {
	private readonly notified = new Set<string>();
	private readonly deps: TerminalNotifierDeps;
	private readonly wakeBudget: IntermediateWakeBudget;

	constructor(deps: TerminalNotifierDeps) {
		this.deps = deps;
		this.wakeBudget = deps.wakeBudget ?? new IntermediateWakeBudget();
	}

	/**
	 * Mark a session as already observed by the agent (e.g. via `bash_output` after exit).
	 * Suppresses any future notification and returns `true` when one was already dispatched
	 * so callers can retract still-queued copies.
	 */
	acknowledge(id: string): boolean {
		const alreadyNotified = this.notified.has(id);
		this.notified.add(id);
		return alreadyNotified;
	}

	notifyCompletion(id: string, runtime: TerminalRuntimeSession): boolean {
		if (this.notified.has(id)) return false;
		if (runtime.killedByAgent) {
			this.notified.add(id);
			return false;
		}
		const delivery = getTerminalNotificationDelivery(this.deps);
		if (!delivery) return false;

		this.notified.add(id);
		// A wait set while the agent's own background session ran: that completion already woke it.
		const decision = runtime.waitOvertaken ? "quiet"
			: runtime.waitingOn !== undefined ? this.wakeBudget.take(intermediateWakeSubjects(runtime, id)) : "allow";
		const content = buildNotice(id, runtime) + (decision === "last" ? `\n${WAKE_LIMIT_NOTICE}` : "");
		const details: TerminalNotificationDetails = {
			terminalSessionId: id,
			backgroundNoticeKey: terminalBackgroundNoticeKey(id),
		};
		delivery.send(content, decision === "quiet" ? { quiet: true, details } : { details });
		return decision !== "quiet";
	}
}
