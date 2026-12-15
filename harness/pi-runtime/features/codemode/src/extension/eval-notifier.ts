import type { ExtensionContext } from "../host-sdk.ts";
import type { EvalDetachedCellNotification, EvalDetachedCellNotifier } from "../tool/detached-cell-manager.ts";

const NON_INTERACTIVE_MODES = new Set(["print", "json"]);

export type EvalNotifyMode = "wake" | "next-turn" | "off";

export const DETACHED_EVAL_MESSAGE_TYPE = "senpi-codemode:detached-eval";
export const EVAL_BACKGROUND_CONSUMED_EVENT = "rubato.background.consumed";

/** Provider retry suffixes after the first line must not create a second wake. */
export function detachedNotificationKey(cellId: string): string {
	return cellId.split(/\r?\n/, 1)[0]?.trim() || cellId;
}

export function evalBackgroundNoticeKey(cellId: string): string {
	return `eval:${detachedNotificationKey(cellId)}`;
}

export interface EvalNotifierMessageDetails {
	readonly cellIds: readonly string[];
	readonly backgroundNoticeKey?: string;
	readonly backgroundNoticeKeys: readonly string[];
}

export interface EvalNotifierCustomMessage {
	readonly customType: typeof DETACHED_EVAL_MESSAGE_TYPE;
	readonly content: string;
	readonly display: false;
	readonly details?: EvalNotifierMessageDetails;
}

export interface EvalNotifierDeps {
	readonly sendMessage: (
		message: EvalNotifierCustomMessage,
		options?: { deliverAs?: "steer" | "followUp"; triggerTurn?: boolean },
	) => void;
	readonly getContext: () => ExtensionContext | undefined;
	readonly getMode: () => EvalNotifyMode;
}

/** Session-scoped completion injector with the same no-spin guards as terminal notifications. */
export class EvalNotifier implements EvalDetachedCellNotifier {
	readonly #deps: EvalNotifierDeps;
	readonly #notified = new Set<string>();

	constructor(deps: EvalNotifierDeps) {
		this.#deps = deps;
	}

	/** Starts a fresh session generation without suppressing reused tool-call ids. */
	reset(): void {
		this.#notified.clear();
	}

	/**
	 * Mark a detached cell as already read (e.g. via `eval({ action: "peek" })` after settle).
	 * Suppresses any future wake and returns `true` when one was already dispatched.
	 */
	acknowledge(cellId: string): boolean {
		const key = detachedNotificationKey(cellId);
		const alreadyNotified = this.#notified.has(key);
		this.#notified.add(key);
		return alreadyNotified;
	}

	notify(cells: readonly EvalDetachedCellNotification[]): void {
		const mode = this.#deps.getMode();
		if (mode === "off") return;
		const ctx = this.#deps.getContext();
		if (ctx === undefined || NON_INTERACTIVE_MODES.has(ctx.mode)
			|| (ctx.model === undefined && process.env.RUBATO_EXTERNAL_WAKE !== "1")) return;
		// Keep each result independently retractable until the common wake gate
		// batches the survivors. Concatenating here leaked a peeked sibling.
		for (const cell of cells) {
			const id = detachedNotificationKey(cell.cellId);
			if (this.#notified.has(id)) continue;
			this.#notified.add(id);
			const key = evalBackgroundNoticeKey(id);
			this.#deps.sendMessage({
				customType: DETACHED_EVAL_MESSAGE_TYPE,
				content: cell.content,
				display: false,
				details: { cellIds: [id], backgroundNoticeKey: key, backgroundNoticeKeys: [key] },
			}, { triggerTurn: true, deliverAs: mode === "wake" ? "steer" : "followUp" });
		}
	}
}
