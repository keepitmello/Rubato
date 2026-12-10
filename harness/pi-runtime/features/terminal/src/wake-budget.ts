import type { TerminalRuntimeSession } from "./runtime-session.ts";

export const INTERMEDIATE_WAKE_LIMIT = 3;
/**
 * The most intermediate wakes one watched job may be granted (monitor `max_wakes`) between
 * two person inputs. An external stream the session must answer (a chat room, an order) needs
 * more than three; a runaway watch still has a fixed worst case, and raising never refills.
 */
export const MAX_GRANTED_WAKE_LIMIT = 100;
export const WAKE_LIMIT_NOTICE =
	"Intermediate wake limit reached. Further progress and wait checks are recorded without waking; the actual job's completion or failure still wakes you. Do not recreate a watcher or sleep-wait to poll it.";
/** Said only for a monitor that is not a sleep-wait: the one kind of watch that may be granted more. */
export const MONITOR_WAKE_GRANT_HINT =
	`Only if this monitor watches an external event stream you must answer as it arrives (a chat room, an order), re-arm it with a higher max_wakes (at most ${MAX_GRANTED_WAKE_LIMIT}).`;

type Subject = object | string;
export type WakeDecision = "allow" | "last" | "quiet";

/** A requested allowance as granted: whole, at least the default, at most the ceiling. */
export function grantedWakeLimit(requested: number): number {
	if (!Number.isFinite(requested)) return INTERMEDIATE_WAKE_LIMIT;
	return Math.min(Math.max(Math.trunc(requested), INTERMEDIATE_WAKE_LIMIT), MAX_GRANTED_WAKE_LIMIT);
}

/**
 * Counts intermediate wakes against the work being watched, not the disposable watcher.
 * Owned by the session bundle, so tool calls, rearming, time and extension reload cannot refill it.
 * Only a new person input resets it; a new job has its own identity.
 * A grant raises one job's allowance (up to MAX_GRANTED_WAKE_LIMIT); it outlives person inputs
 * and ends with the job.
 */
export class IntermediateWakeBudget {
	#objects = new WeakMap<object, number>();
	#strings = new Map<string, number>();
	#objectGrants = new WeakMap<object, number>();
	#stringGrants = new Map<string, number>();

	reset(): void {
		this.#objects = new WeakMap();
		this.#strings.clear();
	}

	finish(subjects: readonly Subject[]): void {
		for (const subject of subjects) {
			if (typeof subject === "string") {
				this.#strings.delete(subject);
				this.#stringGrants.delete(subject);
			} else {
				this.#objects.delete(subject);
				this.#objectGrants.delete(subject);
			}
		}
	}

	/**
	 * Raise these jobs' allowance; never lowers one and never resets what was already spent.
	 * Returns the allowance now in force (the smallest across the subjects).
	 */
	grant(subjects: readonly Subject[], requested: number): number {
		const limit = grantedWakeLimit(requested);
		let inForce = Number.POSITIVE_INFINITY;
		for (const subject of subjects) {
			if (this.#grantOf(subject) < limit) {
				if (typeof subject === "string") this.#stringGrants.set(subject, limit);
				else this.#objectGrants.set(subject, limit);
			}
			inForce = Math.min(inForce, this.#grantOf(subject));
		}
		return Number.isFinite(inForce) ? inForce : limit;
	}

	#grantOf(subject: Subject): number {
		return (typeof subject === "string" ? this.#stringGrants.get(subject) : this.#objectGrants.get(subject)) ?? 0;
	}

	#limitOf(subject: Subject, limit: number): number {
		return Math.max(limit, this.#grantOf(subject));
	}

	#count(subject: Subject): number {
		return typeof subject === "string" ? this.#strings.get(subject) ?? 0 : this.#objects.get(subject) ?? 0;
	}

	/** Highest number of intermediate wakes already spent across these subjects since the last person input. */
	spent(subjects: readonly Subject[]): number {
		let count = 0;
		for (const subject of subjects) count = Math.max(count, this.#count(subject));
		return count;
	}

	/** Restore persisted wake usage after a restart; never lowers a count already spent in this session. */
	restoreSpent(subjects: readonly Subject[], count: number): void {
		const safe = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
		if (safe === 0) return;
		for (const subject of subjects) {
			if (this.#count(subject) >= safe) continue;
			if (typeof subject === "string") this.#strings.set(subject, safe);
			else this.#objects.set(subject, safe);
		}
	}

	canTake(subjects: readonly Subject[], limit = INTERMEDIATE_WAKE_LIMIT): boolean {
		return subjects.every(subject => this.#count(subject) < this.#limitOf(subject, limit));
	}

	take(subjects: readonly Subject[], limit = INTERMEDIATE_WAKE_LIMIT): WakeDecision {
		const unique = [...new Set(subjects)];
		if (!this.canTake(unique, limit)) return "quiet";
		let last = false;
		for (const subject of unique) {
			const next = this.#count(subject) + 1;
			if (typeof subject === "string") this.#strings.set(subject, next);
			else this.#objects.set(subject, next);
			last ||= next >= this.#limitOf(subject, limit);
		}
		return last ? "last" : "allow";
	}
}

/** A wait's observers share the actual background jobs' identities, even across bash and monitor. */
export function intermediateWakeSubjects(runtime: TerminalRuntimeSession | undefined, id: string): readonly Subject[] {
	if (runtime?.waitingOn !== undefined) {
		return runtime.waitingOn.length > 0 ? runtime.waitingOn : ["unbound-terminal-waits"];
	}
	// Recreating the same command changes its terminal id, not its allowance.
	if (runtime?.spawned) return [JSON.stringify(["watch", runtime.spawned.cwd, runtime.spawned.command])];
	return [`monitor:${id}`];
}
