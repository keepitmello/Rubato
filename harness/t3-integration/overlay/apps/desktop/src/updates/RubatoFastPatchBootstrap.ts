// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Fixed Windows shell, before importing the selected runtime.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { compareReleaseVersions } from "./RubatoReleaseUpdater.ts";
import type { PatchManifest } from "./RubatoFastPatch.ts";

export interface FastPatchTuple {
  readonly version: string;
  readonly sequence: number;
  readonly shellCompatHash: string;
  readonly bundleDir: string;
  readonly manifest: PatchManifest;
  readonly runtimeManifest: string;
}
interface Slot extends FastPatchTuple { readonly tupleId: string; attempts: number }
interface State {
  current: Slot | null;
  previous: Slot | null;
  pending: Slot | null;
  highestAcceptedSequence: number;
  lastRollback: { tupleId: string; version: string; reason: string } | null;
}
interface LaunchOptions { shellVersion: string; shellCompatHash: string; maxPendingAttempts?: number }
export interface LaunchTuple { pending: boolean; tuple: Slot | null; effectiveVersion: string; highestAcceptedSequence: number }

export function fastPatchDirectory(env = process.env): string {
  if (!env.LOCALAPPDATA) throw new Error("Missing LocalAppData");
  return path.join(env.LOCALAPPDATA, "Rubato", "fast-patch");
}

const initial = (): State => ({ current: null, pending: null, previous: null, highestAcceptedSequence: 0, lastRollback: null });
const id = (tuple: FastPatchTuple) => `${tuple.sequence}:${tuple.version}`;

/** Single writer: construct once in the main process after acquiring the app instance lock. */
export function createFastPatchBootstrap(options: {
  directory?: string;
  /** Authenticate the signed manifest, bind all paths to its digests and check unpacker receipts. */
  authenticate: (tuple: FastPatchTuple, confirmed: boolean) => Promise<boolean>;
  renameFile?: typeof rename;
}) {
  const directory = options.directory ?? fastPatchDirectory();
  const file = path.join(directory, "fast-patch-state.json");
  let tail = Promise.resolve();
  function exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = tail.then(run);
    tail = result.then(() => {}, () => {});
    return result;
  }
  async function read(): Promise<State> {
    const raw = await readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (raw === null) return initial();
    const state: State = JSON.parse(raw);
    if (!Number.isSafeInteger(state.highestAcceptedSequence) || state.highestAcceptedSequence < 0 ||
        [state.current, state.previous, state.pending].some(t => t !== null &&
          (!t || t.tupleId !== id(t) || !Number.isSafeInteger(t.sequence) || t.sequence < 1 ||
           t.sequence > state.highestAcceptedSequence || !Number.isSafeInteger(t.attempts) || t.attempts < 0))) {
      throw new Error("Invalid fast-patch state");
    }
    return state;
  }
  async function save(state: State) {
    await mkdir(directory, { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
      for (let attempt = 0; ; attempt++) {
        try { await (options.renameFile ?? rename)(temp, file); return; }
        catch (e) {
          if (attempt >= 5 || !["EBUSY", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
          await delay(10 * 2 ** attempt);
        }
      }
    } finally { await rm(temp, { force: true }).catch(() => {}); }
  }
  const authentic = async (tuple: FastPatchTuple, confirmed: boolean) => {
    try {
      return tuple.version === tuple.manifest.version && tuple.sequence === tuple.manifest.sequence &&
        tuple.shellCompatHash === tuple.manifest.shellCompatHash && await options.authenticate(tuple, confirmed);
    } catch { return false; }
  };
  function stagePendingActivation(tuple: FastPatchTuple) {
    return exclusive(async () => {
      const state = await read();
      if (state.pending || tuple.sequence <= state.highestAcceptedSequence ||
          (state.current && compareReleaseVersions(tuple.version, state.current.version) <= 0) ||
          !(await authentic(tuple, false))) throw new Error("Invalid or stale patch");
      state.pending = { ...tuple, tupleId: id(tuple), attempts: 0 };
      // Consume the sequence before restart so a failing release cannot cause an endless retry loop.
      state.highestAcceptedSequence = tuple.sequence;
      await save(state);
    });
  }
  function resolveLaunchTuple({ shellVersion, shellCompatHash, maxPendingAttempts = 2 }: LaunchOptions): Promise<LaunchTuple> {
    return exclusive(async () => {
      const state = await read();
      const before = JSON.stringify(state);
      const compatible = (slot: Slot) => slot.shellCompatHash === shellCompatHash && compareReleaseVersions(slot.version, shellVersion) > 0;
      const pending = state.pending;
      if (pending) {
        const exhausted = pending.attempts >= maxPendingAttempts;
        if (!exhausted && compatible(pending) && pending.sequence === state.highestAcceptedSequence &&
            (!state.current || compareReleaseVersions(pending.version, state.current.version) > 0) && await authentic(pending, false)) {
          pending.attempts++;
        } else {
          state.lastRollback = { tupleId: pending.tupleId, version: pending.version, reason: exhausted ? "boot-failed" : "incompatible" };
          state.pending = null;
        }
      }
      if (state.previous && !compatible(state.previous)) state.previous = null;
      if (state.current && !compatible(state.current)) state.current = null;
      if (!state.pending) {
        if (state.current && !await authentic(state.current, true)) state.current = null;
        if (!state.current && state.previous) {
          if (await authentic(state.previous, true)) state.current = state.previous;
          state.previous = null;
        }
      }
      if (JSON.stringify(state) !== before) await save(state);
      const tuple = state.pending ?? state.current;
      return { tuple, pending: state.pending !== null, effectiveVersion: tuple?.version ?? shellVersion, highestAcceptedSequence: state.highestAcceptedSequence };
    }).catch(() => ({ tuple: null, pending: false, effectiveVersion: shellVersion, highestAcceptedSequence: Number.MAX_SAFE_INTEGER }));
  }
  function confirmBootHealthy(tupleId: string) {
    return exclusive(async () => {
      const state = await read();
      const slot = state.pending;
      if (!slot || slot.tupleId !== tupleId || !slot.attempts || !await authentic(slot, false)) return [];
      const retired = state.previous;
      state.previous = state.current;
      state.current = slot;
      state.pending = null;
      state.highestAcceptedSequence = Math.max(slot.sequence, state.highestAcceptedSequence);
      await save(state);
      // Only return authenticated generation directories, never shared payload/pack directories.
      return retired && retired.bundleDir !== slot.bundleDir && retired.bundleDir !== state.previous?.bundleDir &&
        await authentic(retired, true) ? [retired.bundleDir] : [];
    });
  }
  async function confirmAfterHealth(tupleId: string, rendererReady: Promise<void>, rpcReady: Promise<void>) {
    await Promise.all([rendererReady, rpcReady]);
    return confirmBootHealthy(tupleId);
  }
  return { stagePendingActivation, resolveLaunchTuple, confirmBootHealthy, confirmAfterHealth };
}
