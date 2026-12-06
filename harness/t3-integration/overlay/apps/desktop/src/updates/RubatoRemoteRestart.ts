// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- A plain file watch in Electron main, outside the Effect runtime.
// A paired phone restarts a packaged Rubato through two files, because the server that hears the
// phone runs as this app's child and cannot quit it. The server (src/app/service.mjs restart-app)
// writes request.json; this app takes it, writes result.json "running" with its pid, and restarts
// (RubatoReleaseUpdates.ts restartPackagedRubatoApp). The app that comes up next finds that
// "running" from a pid that is gone and marks it "succeeded", which the phone reads as done.
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface RemoteRestartRequest {
  readonly token: string;
  readonly requestedAt: string;
}

export interface RemoteRestartResult {
  readonly token: string;
  readonly kind: "restart";
  readonly status: "running" | "succeeded" | "failed";
  readonly message: string | null;
  readonly pid: number;
  readonly at: string;
}

/** A request older than this was left by an app that never took it; the phone gave up on it. */
export const REMOTE_RESTART_REQUEST_MAX_AGE_MS = 60_000;
const POLL_MS = 1_500;

/** Same place as service.mjs remoteRestartDirectory: the server inherits this app's environment. */
export function remoteRestartDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.HOME || env.USERPROFILE || homedir(), ".rubato-pi", "app-restart");
}

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 2) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}

export function watchRemoteRestart(options: {
  readonly restart: () => Promise<{ readonly accepted: boolean; readonly reason?: string }>;
  readonly directory?: string;
  readonly pid?: number;
  readonly alive?: (pid: number) => boolean;
  readonly now?: () => number;
  readonly intervalMs?: number;
}) {
  const directory = options.directory ?? remoteRestartDirectory();
  const pid = options.pid ?? process.pid;
  const isAlive = options.alive ?? alive;
  const now = options.now ?? Date.now;
  const requestPath = path.join(directory, "request.json");
  const resultPath = path.join(directory, "result.json");
  let polling = false;
  const result = (token: string, status: RemoteRestartResult["status"], message: string | null = null) =>
    writeJson(resultPath, {
      token, kind: "restart", status, message, pid, at: new Date(now()).toISOString(),
    } satisfies RemoteRestartResult);

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      // The restart this app came up from: its "running" came from an app that is gone now.
      const last = await readJson<RemoteRestartResult>(resultPath);
      if (last?.status === "running" && last.pid !== pid && !isAlive(last.pid)) {
        await result(last.token, "succeeded");
      }
      const request = await readJson<RemoteRestartRequest>(requestPath);
      if (!request) return;
      // Taking the file is the claim: a second app instance or poll cannot take it again.
      try {
        await unlink(requestPath);
      } catch {
        return;
      }
      const requestedAt = Date.parse(request.requestedAt);
      if (typeof request.token !== "string" || !(now() - requestedAt <= REMOTE_RESTART_REQUEST_MAX_AGE_MS)) return;
      await result(request.token, "running");
      let answer: Awaited<ReturnType<typeof options.restart>>;
      try {
        answer = await options.restart();
      } catch (error) {
        answer = { accepted: false, reason: error instanceof Error ? error.message : String(error) };
      }
      if (!answer.accepted) await result(request.token, "failed", answer.reason ?? "Rubato did not restart.");
    } catch (error) {
      console.warn("RubatoRemoteRestart: could not read the phone's restart request:", error);
    } finally {
      polling = false;
    }
  }

  const ready = mkdir(directory, { recursive: true, mode: 0o700 }).then(poll, () => undefined);
  const timer = setInterval(() => void poll(), options.intervalMs ?? POLL_MS);
  timer.unref?.();
  return { ready, poll, stop: () => clearInterval(timer) };
}
