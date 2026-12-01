// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// A Mac that ran Rubato from a checkout has launchd jobs the packaged app replaces: the profile
// engine (pi-server launchd.mjs) and the one-shot GUI updater (gui-update.mjs). Left loaded, the
// engine job would be a second engine on the same profile and the updater would rebuild a checkout
// over the installed app. The packaged app removes both when it starts — only for the account's own
// home, never a test HOME. Only the job definitions go; conversations, settings, auth and memory
// (~/.rubato-pi, ~/.rubato/t3-home) are not touched.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const LEGACY_LAUNCHD_LABELS = [
  "com.keepitmello.rubato.engine",
  "com.keepitmello.rubato.gui-update",
] as const;

export interface LaunchctlResult { readonly ok: boolean; readonly stdout: string }

export interface LegacyMigrationDeps {
  readonly platform: NodeJS.Platform;
  /** The HOME the app runs with. */
  readonly home: string;
  /** The account's real home (os.userInfo().homedir), which HOME must be for anything to happen. */
  readonly accountHome: string;
  readonly uid: number;
  readonly launchctl: (args: readonly string[]) => Promise<LaunchctlResult>;
  readonly exists: (file: string) => boolean;
  readonly remove: (file: string) => void;
  readonly writeReceipt: (file: string, text: string) => void;
  readonly log: (line: string) => void;
  readonly labels?: readonly string[];
}

export interface LegacyMigrationResult {
  readonly applied: boolean;
  /** Why nothing was looked at: not macOS, or not the account's own home. */
  readonly skipped: "platform" | "not-account-home" | null;
  readonly removed: readonly string[];
  readonly failed: readonly string[];
}

const samePath = (a: string, b: string) => {
  try { return NodeFS.realpathSync(a) === NodeFS.realpathSync(b); } catch { return NodePath.resolve(a) === NodePath.resolve(b); }
};

/** Boots out and deletes each legacy job that is loaded or has a plist. Idempotent; cheap when there is none. */
export async function migrateLegacyLaunchAgents(deps: LegacyMigrationDeps): Promise<LegacyMigrationResult> {
  if (deps.platform !== "darwin") return { applied: false, skipped: "platform", removed: [], failed: [] };
  if (!samePath(deps.home, deps.accountHome)) return { applied: false, skipped: "not-account-home", removed: [], failed: [] };
  const agentsDir = NodePath.join(deps.home, "Library", "LaunchAgents");
  const domain = `gui/${deps.uid}`;
  const removed: string[] = [];
  const failed: string[] = [];
  for (const label of deps.labels ?? LEGACY_LAUNCHD_LABELS) {
    const plist = NodePath.join(agentsDir, `${label}.plist`);
    const target = `${domain}/${label}`;
    const present = deps.exists(plist);
    const loaded = (await deps.launchctl(["print", target])).ok;
    if (!present && !loaded) continue;
    // The file goes first, so nothing loads the job again while it is booted out.
    try { if (present) deps.remove(plist); } catch (error) {
      deps.log(`rubato migration: could not remove ${plist}: ${String(error)}`);
      failed.push(label);
      continue;
    }
    // bootout stops the job's process; the old engine drains on that SIGTERM, and the app's own
    // engine waits for the profile lock until it ends (cli.mjs --supervised).
    if (loaded && !(await deps.launchctl(["bootout", target])).ok && (await deps.launchctl(["print", target])).ok) {
      deps.log(`rubato migration: launchctl bootout ${target} failed`);
      failed.push(label);
      continue;
    }
    removed.push(label);
    deps.log(`rubato migration: removed legacy launchd job ${label}`);
  }
  if (removed.length > 0) {
    deps.writeReceipt(NodePath.join(deps.home, ".rubato-pi", "migrations", "legacy-launchd.json"),
      `${JSON.stringify({ version: 1, removed, at: new Date().toISOString() }, null, 2)}\n`);
  }
  return { applied: true, skipped: null, removed, failed };
}

/** The real launchctl (RUBATO_LAUNCHCTL_BIN names another, as pi-server launchd.mjs does). */
export function runLaunchctl(env: NodeJS.ProcessEnv = process.env) {
  const bin = env.RUBATO_LAUNCHCTL_BIN || "/bin/launchctl";
  return (args: readonly string[]) => new Promise<LaunchctlResult>((resolve) => {
    NodeChildProcess.execFile(bin, [...args], { timeout: 180_000 }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout ?? "") }));
  });
}

/** The app's own migration run, with the real launchctl and file system. */
export function migrateLegacyLaunchAgentsForApp(env: NodeJS.ProcessEnv = process.env): Promise<LegacyMigrationResult> {
  let accountHome = "";
  try { accountHome = NodeOS.userInfo().homedir; } catch { /* no account record */ }
  return migrateLegacyLaunchAgents({
    platform: process.platform,
    home: env.HOME ?? accountHome,
    accountHome,
    uid: process.getuid?.() ?? 0,
    launchctl: runLaunchctl(env),
    exists: NodeFS.existsSync,
    remove: (file) => NodeFS.rmSync(file, { force: true }),
    writeReceipt: (file, text) => { NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 }); NodeFS.writeFileSync(file, text, { mode: 0o600 }); },
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  });
}
