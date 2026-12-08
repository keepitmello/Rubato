/**
 * The terminal manifest's read side and restore orchestrator: the strict fail-closed
 * parse every persisted manifest must survive, plus `restoreTerminalState`, which
 * replays the manifest after a restart. Each monitor is classified by its durability
 * class and handed to that class's handler; ephemeral monitors and background sessions
 * are always lost, and an expired watch never reaches its handler. The real durable
 * handlers live with the monitor tool (`createMonitorRestoreHandlers`); the defaults
 * here report `lost` for a caller that cannot restart anything.
 */

import { InvalidSidecarStoreError, type SidecarStore, type SidecarStoreRef } from "./host/sidecar-store.ts";
import {
	type ManifestBackgroundSession,
	type ManifestMonitor,
	TERMINAL_MANIFEST_VERSION,
	type TerminalManifest,
} from "./terminal-manifest.ts";

export class InvalidTerminalManifestError extends InvalidSidecarStoreError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "InvalidTerminalManifestError";
	}
}

type Raw = Record<string, unknown>;

const RUNTIME_KINDS = ["command", "file"] as const;
const DURABILITY_CLASSES = ["ephemeral", "restartable-command", "checkpointed-file"] as const;
const FILE_EVENTS = ["create", "modify"] as const;
const isStr = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isNum = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isBool = (value: unknown): value is boolean => typeof value === "boolean";
const isObj = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);

function invalid(message: string): never {
	throw new InvalidTerminalManifestError(`terminal manifest is invalid: ${message}`);
}

function str(raw: Raw, field: string): string {
	if (!isStr(raw[field])) invalid(`field ${field} must be a non-empty string`);
	return raw[field];
}

function num(raw: Raw, field: string): number {
	if (!isNum(raw[field])) invalid(`field ${field} must be a finite number`);
	return raw[field];
}

function bool(raw: Raw, field: string): boolean {
	if (!isBool(raw[field])) invalid(`field ${field} must be a boolean`);
	return raw[field];
}

function opt<T>(raw: Raw, field: string, required: (raw: Raw, field: string) => T): T | undefined {
	return raw[field] === undefined ? undefined : required(raw, field);
}

function oneOf<T extends string>(values: readonly T[], raw: Raw, field: string): T {
	const value = raw[field];
	if (typeof value !== "string" || !values.includes(value as T))
		invalid(`field ${field} must be one of: ${values.join(", ")}`);
	return value as T;
}

function checkpoint(raw: unknown): { dev: number; ino: number; size: number; mtimeMs: number } {
	if (!isObj(raw)) invalid("field lastCheckpoint must be an object");
	return { dev: num(raw, "dev"), ino: num(raw, "ino"), size: num(raw, "size"), mtimeMs: num(raw, "mtimeMs") };
}

function fireWindow(raw: unknown): { startMs: number; count: number } {
	if (!isObj(raw)) invalid("field fireWindow must be an object");
	return { startMs: num(raw, "startMs"), count: num(raw, "count") };
}

function parseMonitor(entry: unknown): ManifestMonitor {
	if (!isObj(entry)) invalid("a monitor entry must be an object");
	return {
		monitorId: str(entry, "monitorId"),
		sessionId: str(entry, "sessionId"),
		description: str(entry, "description"),
		runtimeKind: oneOf(RUNTIME_KINDS, entry, "runtimeKind"),
		durabilityClass: oneOf(DURABILITY_CLASSES, entry, "durabilityClass"),
		command: opt(entry, "command", str),
		path: opt(entry, "path", str),
		event: opt(entry, "event", (raw, field) => oneOf(FILE_EVENTS, raw, field)),
		filter: opt(entry, "filter", str),
		cwd: opt(entry, "cwd", str),
		approvedParent: opt(entry, "approvedParent", str),
		createdAt: num(entry, "createdAt"),
		expiresAt: entry.expiresAt === undefined || entry.expiresAt === null ? null : num(entry, "expiresAt"),
		persistent: bool(entry, "persistent"),
		suspended: bool(entry, "suspended"),
		lastCheckpoint: entry.lastCheckpoint === null ? null : checkpoint(entry.lastCheckpoint),
		deliveryPaused: bool(entry, "deliveryPaused"),
		wakeCount: num(entry, "wakeCount"),
		fireWindow: fireWindow(entry.fireWindow),
		...(entry.maxWakes === undefined ? {} : { maxWakes: num(entry, "maxWakes") }),
	};
}

function parseBackgroundSession(entry: unknown): ManifestBackgroundSession {
	if (!isObj(entry)) invalid("a background session entry must be an object");
	return { id: str(entry, "id"), command: str(entry, "command"), startedAtMs: num(entry, "startedAtMs") };
}

/** Strict fail-closed domain parse; the sidecar store has already checked version and session. */
export function parseTerminalManifest(raw: unknown, ref: SidecarStoreRef): TerminalManifest {
	if (!isObj(raw)) invalid("the payload must be an object");
	if (!Array.isArray(raw.monitors)) invalid("field monitors must be an array");
	if (!Array.isArray(raw.backgroundSessions)) invalid("field backgroundSessions must be an array");
	return {
		version: TERMINAL_MANIFEST_VERSION,
		sessionId: ref.sessionId,
		monitors: raw.monitors.map(parseMonitor),
		backgroundSessions: raw.backgroundSessions.map(parseBackgroundSession),
		updatedAt: num(raw, "updatedAt"),
	};
}

/** `fired`: what the watch waited for already happened while nothing watched (a file appeared or changed). */
export type RestoreOutcome = "restored" | "lost" | "fired" | "muted" | "attachedElsewhere";

export interface RestoreHandlerResult {
	readonly outcome: RestoreOutcome;
}

export interface RestoreHandlerContext {
	readonly nowMs: number;
	/** When the previous generation last wrote the manifest: its shutdown, or its last transition before a crash. */
	readonly downSinceMs: number;
}

export type RestoreHandler = (
	monitor: ManifestMonitor,
	context: RestoreHandlerContext,
) => RestoreHandlerResult | Promise<RestoreHandlerResult>;

export interface RestoreHandlers {
	readonly "restartable-command": RestoreHandler;
	readonly "checkpointed-file": RestoreHandler;
}

/** Default durability handlers for a caller that cannot restart watches: every durable monitor is lost. */
export const stubRestoreHandlers: RestoreHandlers = {
	"restartable-command": () => ({ outcome: "lost" }),
	"checkpointed-file": () => ({ outcome: "lost" }),
};

export interface RestoreDigest {
	restored: number;
	lost: number;
	fired: number;
	expired: number;
	muted: number;
	attachedElsewhere: number;
	storeError: boolean;
	/** Whether a manifest from an earlier generation existed at all. */
	found: boolean;
	/** What each counted watch was for, in manifest order (background sessions by command). */
	described: { restored: string[]; lost: string[]; fired: string[] };
}

export interface RestoreTerminalStateOptions {
	readonly manifest: SidecarStore<TerminalManifest>;
	readonly handlers?: Partial<RestoreHandlers>;
	readonly now?: () => number;
}

export async function restoreTerminalState(options: RestoreTerminalStateOptions): Promise<RestoreDigest> {
	const digest: RestoreDigest = {
		restored: 0,
		lost: 0,
		fired: 0,
		expired: 0,
		muted: 0,
		attachedElsewhere: 0,
		storeError: false,
		found: false,
		described: { restored: [], lost: [], fired: [] },
	};
	let state: TerminalManifest | null;
	try {
		state = await options.manifest.read();
	} catch {
		// Fail closed: a corrupt or foreign manifest restores nothing and reports the store error.
		return { ...digest, storeError: true };
	}
	if (state === null) return digest;
	digest.found = true;
	const now = (options.now ?? Date.now)();
	const context: RestoreHandlerContext = { nowMs: now, downSinceMs: state.updatedAt };
	const handlers: RestoreHandlers = { ...stubRestoreHandlers, ...options.handlers };
	for (const monitor of state.monitors) {
		if (monitor.expiresAt !== null && monitor.expiresAt < now) {
			digest.expired += 1;
			continue;
		}
		if (monitor.durabilityClass === "ephemeral") {
			digest.lost += 1;
			digest.described.lost.push(monitor.description);
			continue;
		}
		let outcome: RestoreOutcome;
		try {
			outcome = (await handlers[monitor.durabilityClass](monitor, context)).outcome;
		} catch {
			outcome = "lost";
		}
		digest[outcome] += 1;
		if (outcome === "restored" || outcome === "lost" || outcome === "fired") digest.described[outcome].push(monitor.description);
	}
	// Background sessions carry no durable identity: every one of them is lost.
	digest.lost += state.backgroundSessions.length;
	for (const background of state.backgroundSessions) digest.described.lost.push(background.command);
	return digest;
}
