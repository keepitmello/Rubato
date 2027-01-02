// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- A plain Electron IPC module beside RubatoUpdates, outside the Effect runtime.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type {
  RubatoPermissionAction,
  RubatoPermissionId,
  RubatoPermissionStatus,
  RubatoPermissionsState,
  RubatoServiceId,
} from "@t3tools/contracts";
import { MAC_PERMISSION_SETTINGS_URLS, type MacPermission } from "./MacPermission.ts";
import { MacPermissionHelper, macAppBundlePath } from "./MacPermissionHelper.ts";
import { pathToFileURL } from "node:url";
import {
  buildWindowsCuaInstallerInvocation,
  CUA_WINDOWS_INSTALL_SCRIPT,
  repairRegistration,
  startCuaDaemon,
  syncCuaDriverWithAppUpdate,
} from "./CuaDaemon.ts";
import { RUBATO_SERVICES, readServices, rubatoHarness, startService } from "./RubatoServices.ts";

// macOS privacy permissions for the Rubato app and everything it spawns.
// Session commands (screencapture, osascript) run as children of this app,
// so macOS checks the grant against Rubato.app, not against the tool.

type ElectronServices = Pick<
  typeof import("electron"),
  "ipcMain" | "systemPreferences" | "desktopCapturer" | "shell" | "app" | "nativeImage"
>;

const exec = promisify(execFile);
const GET_CHANNEL = "rubato:permissions:get";
const ACTION_CHANNEL = "rubato:permissions:action";
const IDS: readonly RubatoPermissionId[] = ["screen", "accessibility", "fullDisk", "automation"];
const ACTIONS: readonly RubatoPermissionAction[] = [
  "request", "open", "reset", "relaunch", "cua-install", "cua-start", "cua-grant", "cua-update", "cua-repair",
  "service-start",
];
// Cua Driver is the computer-use backend. It runs as its own daemon app, so its
// grants belong to CuaDriver.app, not to Rubato.
const CUA_APP = "/Applications/CuaDriver.app";
const CUA_BIN = `${CUA_APP}/Contents/MacOS/cua-driver`;
// The vendor's documented installer: puts CuaDriver.app in /Applications and
// cua-driver on PATH (~/.local/bin), preserving grants across compatible releases.
const CUA_INSTALLER = 'curl -fsSL https://cua.ai/driver/install.sh | /bin/bash';
const CUA_INSTALLER_WIN = CUA_WINDOWS_INSTALL_SCRIPT;

function execWithInput(
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; env?: NodeJS.ProcessEnv; input?: string },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const { input, ...execOptions } = options;
    const child = execFile(file, [...args], execOptions, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

function resolveCuaBin(): string {
  const home = homedir();
  if (process.platform === "darwin") {
    if (existsSync(CUA_BIN)) return CUA_BIN;
    const localBin = path.join(home, ".local", "bin", "cua-driver");
    return existsSync(localBin) ? localBin : CUA_BIN;
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const candidates = [
      path.join(localAppData, "Programs", "Cua", "cua-driver", "bin", "cua-driver.exe"),
      path.join(home, ".cua-driver", "packages", "current", "cua-driver.exe"),
      path.join(localAppData, "cua-driver", "cua-driver.exe"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return "cua-driver.exe";
  }
  const localBin = path.join(home, ".local", "bin", "cua-driver");
  return existsSync(localBin) ? localBin : "cua-driver";
}
const AUTOMATION_TARGET = "com.apple.systemevents";
const AUTOMATION_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation";
// tccutil service names. Resetting drops a grant that was tied to an older build.
const TCC_SERVICES: Record<RubatoPermissionId, string> = {
  screen: "ScreenCapture",
  accessibility: "Accessibility",
  fullDisk: "SystemPolicyAllFiles",
  automation: "AppleEvents",
};
// Permissions T3's drag helper can place into the System Settings list.
const HELPER_PERMISSIONS: Partial<Record<RubatoPermissionId, MacPermission>> = {
  screen: "screen-recording",
  accessibility: "accessibility",
  fullDisk: "full-disk-access",
};

const userTccDb = () =>
  path.join(homedir(), "Library", "Application Support", "com.apple.TCC", "TCC.db");
const SYSTEM_TCC_DB = "/Library/Application Support/com.apple.TCC/TCC.db";
// Folders only Full Disk Access can list. macOS 27 no longer keeps a per-user
// TCC folder, so several are tried; the first that exists decides.
const fullDiskProbes = () => [
  "/Library/Application Support/com.apple.TCC",
  path.join(homedir(), "Library", "Safari"),
  path.join(homedir(), "Library", "Mail"),
];
const AUTOMATION_SILENT_JXA = [
  'ObjC.import("Foundation");',
  'ObjC.import("ApplicationServices");',
  'ObjC.bindFunction("AEDeterminePermissionToAutomateTarget", ["int", ["pointer", "unsigned int", "unsigned int", "bool"]]);',
  `const target = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier($("${AUTOMATION_TARGET}"));`,
  '$.AEDeterminePermissionToAutomateTarget(target.aeDesc, 0x2a2a2a2a, 0x2a2a2a2a, false);',
].join("\n");

const windows = new Map<number, { window: BrowserWindow; origin: string }>();
let registered = false;
// The server settings name the Rubato checkout, whose installers start the background services.
let serverSettingsPath: string | undefined;
let helper: MacPermissionHelper | undefined;
// An Apple Event probe is the only status source without Full Disk Access.
let automationProbe: RubatoPermissionStatus | undefined;
let bundleInfo: Promise<{ bundle: string | null; id: string | null }> | undefined;
let signingCache: Promise<RubatoPermissionsState["signing"]> | undefined;
let cuaLatestCache: { value: string | null; checkedAt: number } | undefined;
const CUA_LATEST_TTL_MS = 10 * 60_000;

function authorizedWindow(event: IpcMainInvokeEvent) {
  const entry = windows.get(event.sender.id);
  if (
    !entry ||
    entry.window.isDestroyed() ||
    event.senderFrame !== entry.window.webContents.mainFrame ||
    new URL(event.senderFrame.url).origin !== entry.origin
  ) {
    throw new Error("Untrusted permissions sender");
  }
  return entry.window;
}

function readBundleInfo(electron: ElectronServices) {
  bundleInfo ??= (async () => {
    const bundle = macAppBundlePath(electron.app.getPath("exe")) ?? null;
    if (!bundle) return { bundle, id: null };
    const id = await exec("/usr/bin/plutil", [
      "-extract", "CFBundleIdentifier", "raw", "-o", "-", path.join(bundle, "Contents", "Info.plist"),
    ]).then(({ stdout }) => stdout.trim(), () => "");
    return { bundle, id: /^[A-Za-z0-9.-]+$/.test(id) ? id : null };
  })();
  return bundleInfo;
}

async function signing(bundle: string | null): Promise<RubatoPermissionsState["signing"]> {
  if (!bundle) return "unknown";
  try {
    const { stdout, stderr } = await exec("/usr/bin/codesign", ["-dr", "-", bundle]);
    const text = `${stdout}\n${stderr}`;
    if (/certificate (leaf|root)/.test(text)) return "stable";
    if (/cdhash/.test(text)) return "adhoc";
  } catch {}
  return "unknown";
}

async function fullDiskAccess(): Promise<RubatoPermissionStatus> {
  for (const folder of fullDiskProbes()) {
    try {
      await readdir(folder);
      return "granted";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") return "denied";
    }
  }
  return "unknown";
}

async function automationFromTcc(bundleId: string | null): Promise<RubatoPermissionStatus> {
  if (!bundleId) return "unknown";
  for (const dbPath of [userTccDb(), SYSTEM_TCC_DB]) {
    try {
      const { stdout } = await exec("/usr/bin/sqlite3", [
        "-readonly",
        dbPath,
        `select auth_value from access where service='kTCCServiceAppleEvents' and client='${bundleId}' and indirect_object_identifier='${AUTOMATION_TARGET}';`,
      ]);
      const value = stdout.trim();
      if (value === "2" || value === "3") return "granted";
      if (value === "0") return "denied";
    } catch {}
  }
  return "unknown";
}

/**
 * Non-prompting Automation check via AEDeterminePermissionToAutomateTarget(..., false).
 * Works on macOS 26/27 where ~/Library/Application Support/com.apple.TCC/TCC.db no longer exists,
 * and does not require Full Disk Access.
 */
async function checkAutomationSilent(): Promise<RubatoPermissionStatus> {
  try {
    const { stdout } = await exec(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", AUTOMATION_SILENT_JXA],
      { timeout: 5_000 },
    );
    const code = Number.parseInt(stdout.trim(), 10);
    if (code === 0) return "granted";
    // -1743: errAEEventNotPermitted (explicitly denied), -1744: errAEEventWouldRequireUserConsent (not yet granted).
    if (code === -1743 || code === -1744) return "denied";
  } catch {}
  return "unknown";
}

async function probeAutomation(): Promise<RubatoPermissionStatus> {
  // Asks macOS the first time. Denied answers fail at once with -1743.
  try {
    await exec(
      "/usr/bin/osascript",
      ["-e", `tell application id "${AUTOMATION_TARGET}" to count processes`],
      { timeout: 120_000 },
    );
    return "granted";
  } catch (error) {
    const text = String((error as { stderr?: unknown }).stderr ?? "");
    return /-1743|not authori[sz]ed|허용되지/i.test(text) ? "denied" : "unknown";
  }
}

// Output of a cua-driver command, including on a non-zero exit ("daemon is not running").
const cuaText = (args: string[], timeout = 15_000) =>
  exec(resolveCuaBin(), args, { timeout, windowsHide: true }).then(
    ({ stdout, stderr }) => `${stdout}${stderr}`,
    (error: { stdout?: unknown; stderr?: unknown }) => `${error.stdout ?? ""}${error.stderr ?? ""}`,
  );

const cuaJson = async <T>(args: string[], timeout = 15_000): Promise<T | null> => {
  try {
    const { stdout } = await exec(resolveCuaBin(), args, { timeout, windowsHide: true }).catch(error => {
      // doctor exits non-zero when it has findings; its structured probes are still useful.
      if (args[0] === "doctor" && typeof error.stdout === "string") return { stdout: error.stdout as string };
      throw error;
    });
    return JSON.parse(stdout) as T;
  } catch {
    return null;
  }
};

async function diagnosticState(running: boolean): Promise<RubatoPermissionsState["cua"]["diagnostics"]> {
  if (process.platform !== "darwin") return undefined;
  const harness = await rubatoHarness(serverSettingsPath);
  if (!harness) return undefined;
  const source = path.join(harness, "pi-runtime/features/media-tools/src/research/cua-health.mjs");
  const { driverHealth } = await import(pathToFileURL(source).href);
  const [report, doctor] = await Promise.all([
    running ? cuaJson(["call", "health_report", "{}"], 4000) : null,
    cuaJson(["doctor", "--json"], 4000),
  ]);
  return driverHealth(report, doctor);
}

async function cuaState(): Promise<RubatoPermissionsState["cua"]> {
  const version = (await cuaText(["--version"])).match(/cua-driver\s+(\S+)/)?.[1] ?? null;
  if (!version) {
    return { installed: false, version: null, latest: null, running: false, accessibility: "unknown", screenRecording: "unknown" };
  }
  const running = /daemon is running/.test(await cuaText(["status"]));
  // Only macOS requires TCC Accessibility / Screen Recording grants for Cua Driver.
  let accessibility: RubatoPermissionStatus = process.platform === "darwin" ? "unknown" : "granted";
  let screenRecording: RubatoPermissionStatus = process.platform === "darwin" ? "unknown" : "granted";
  if (process.platform === "darwin" && running) {
    const status = await cuaJson<{
      accessibility?: boolean | { granted?: boolean };
      screen_recording?: boolean | { granted?: boolean };
      screenRecording?: boolean;
    }>(["permissions", "status", "--json"]);
    if (status) {
      const acc = status.accessibility === true || (typeof status.accessibility === "object" && status.accessibility?.granted === true);
      const scr =
        status.screen_recording === true ||
        status.screenRecording === true ||
        (typeof status.screen_recording === "object" && status.screen_recording?.granted === true);
      accessibility = acc ? "granted" : "denied";
      screenRecording = scr ? "granted" : "denied";
    }
  }
  let latest = cuaLatestCache?.value ?? null;
  if (!cuaLatestCache || Date.now() - cuaLatestCache.checkedAt > CUA_LATEST_TTL_MS) {
    const update = await cuaJson<{ latest_version?: string }>(["check-update", "--json"]);
    latest = update?.latest_version ?? latest;
    cuaLatestCache = { value: latest, checkedAt: Date.now() };
  }
  const diagnostics = await diagnosticState(running).catch(() => undefined);
  if (diagnostics?.accessibilityDenied) accessibility = "denied";
  if (diagnostics?.screenDenied) screenRecording = "denied";
  return { installed: true, version, latest, running, accessibility, screenRecording, ...(diagnostics && { diagnostics }) };
}

let cuaTask: Promise<unknown> | undefined;
const startCua = () => {
  if (process.platform !== "darwin") {
    return startCuaDaemon({
      running: async () => /daemon is running/.test(await cuaText(["status"])),
      servePids: async () => [],
      open: async () => {
        const child = spawn(resolveCuaBin(), ["serve"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.unref();
      },
      kill: () => undefined,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  }
  return startCuaDaemon({
    running: async () => /daemon is running/.test(await cuaText(["status"])),
    servePids: () =>
      exec("/usr/bin/pgrep", ["-f", `^${CUA_BIN} serve`]).then(
        ({ stdout }) => stdout.split(/\s+/).filter(Boolean).map(Number),
        () => [],
      ),
    // LaunchServices, so the daemon is its own responsible process and asks with its own identity.
    open: () => exec("/usr/bin/open", ["-g", "-a", CUA_APP]).then(() => undefined, () => undefined),
    kill: (pid) => {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
};

async function cuaAction(action: RubatoPermissionAction) {
  if (action === "cua-start") return startCua();
  if (action === "cua-grant") {
    if (process.platform !== "darwin") return;
    await startCua();
    // Walks the user through the prompts and waits for them; the page polls meanwhile.
    cuaTask ??= exec(CUA_BIN, ["permissions", "grant"], { timeout: 600_000 })
      .catch(() => undefined).finally(() => { cuaTask = undefined; });
    return;
  }
  if (process.platform === "win32") {
    if (action === "cua-update") {
      await exec(resolveCuaBin(), ["stop"], { timeout: 15_000, windowsHide: true }).catch(() => undefined);
    }
    const inv = buildWindowsCuaInstallerInvocation(process.env, homedir(), CUA_INSTALLER_WIN);
    await execWithInput(inv.file, inv.args, {
      timeout: 600_000,
      windowsHide: true,
      env: inv.env,
      input: inv.stdin,
    });
    await startCua();
    return;
  }
  const bin = resolveCuaBin();
  const command = action === "cua-install" ? CUA_INSTALLER : `${JSON.stringify(bin)} update --apply`;
  await exec("/bin/bash", ["-lc", command], { timeout: 600_000 });
  await startCua();
}

async function readState(electron: ElectronServices): Promise<RubatoPermissionsState> {
  if (process.platform !== "darwin") {
    return {
      services: [],
      cua: await cuaState(),
      appPath: null,
      bundleId: null,
      signing: "unknown",
      items: [],
    };
  }
  const { bundle, id } = await readBundleInfo(electron);
  signingCache ??= signing(bundle);
  const [disk, silentAutomation, services, cua, signingState] = await Promise.all([
    fullDiskAccess(),
    checkAutomationSilent(),
    rubatoHarness(serverSettingsPath).then((harness) => readServices(harness)),
    cuaState(),
    signingCache,
  ]);
  let automation: RubatoPermissionStatus =
    silentAutomation !== "unknown" ? silentAutomation : (automationProbe ?? "unknown");
  if (automation === "unknown" && disk === "granted") {
    const recorded = await automationFromTcc(id);
    if (recorded !== "unknown") automation = recorded;
  }
  const statuses: Record<RubatoPermissionId, RubatoPermissionStatus> = {
    screen: electron.systemPreferences.getMediaAccessStatus("screen") === "granted" ? "granted" : "denied",
    accessibility: electron.systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
    fullDisk: disk,
    automation,
  };
  return {
    services,
    cua,
    appPath: bundle,
    bundleId: id,
    signing: signingState,
    items: IDS.map((permission) => ({ id: permission, status: statuses[permission] })),
  };
}

// The helper takes PNG paths, like T3's own permission flow. Do not ask macOS
// for the bundle icon: app.getFileIcon() crashed the whole app inside
// IconLoader::ReadIcon (Electron 44, SIGTRAP on a pool thread) the moment a
// grant opened this panel. install-gui.sh lays the Rubato PNG where T3 reads its
// icon, so the source build carries it under assets/prod.
const helperIconPaths = () => [
  path.join(__dirname, "../resources/icon.png"),
  path.join(__dirname, "../../../assets/prod/black-macos-1024.png"),
  path.join(__dirname, "../../../assets/prod/black-universal-1024.png"),
];

async function openSettings(
  electron: ElectronServices,
  permission: RubatoPermissionId,
  owner: BrowserWindow,
) {
  const pane = HELPER_PERMISSIONS[permission];
  await electron.shell.openExternal(pane ? MAC_PERMISSION_SETTINGS_URLS[pane] : AUTOMATION_SETTINGS_URL);
  const { bundle } = await readBundleInfo(electron);
  if (!pane || !bundle) return;
  // The floating panel lets the user drag Rubato into the list, which is the
  // only way to add an app that macOS has not listed yet (Full Disk Access).
  helper ??= new MacPermissionHelper();
  const isGranted = async () =>
    (await readState(electron)).items.find((item) => item.id === permission)?.status === "granted";
  await helper
    .show(pane, path.join(__dirname, "mac-permission-preload.cjs"), owner, helperIconPaths(), isGranted)
    .catch((error) => console.warn("Rubato permission helper:", error));
}

async function request(electron: ElectronServices, permission: RubatoPermissionId, owner: BrowserWindow) {
  if (permission === "screen") {
    // Registers the app in the list and shows macOS's own prompt once.
    await electron.desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
      .catch(() => undefined);
  } else if (permission === "accessibility") {
    electron.systemPreferences.isTrustedAccessibilityClient(true);
  } else if (permission === "automation") {
    automationProbe = await probeAutomation();
  }
  const state = await readState(electron);
  if (state.items.find((item) => item.id === permission)?.status !== "granted") {
    await openSettings(electron, permission, owner);
  }
}

async function reset(electron: ElectronServices, permission: RubatoPermissionId) {
  const { id } = await readBundleInfo(electron);
  if (!id) throw new Error("Rubato bundle id is unknown");
  await exec("/usr/bin/tccutil", ["reset", TCC_SERVICES[permission], id]);
  if (permission === "automation") automationProbe = undefined;
}

export function attachRubatoPermissions(
  window: BrowserWindow,
  electron: ElectronServices,
  applicationUrl: string,
  settingsPath?: string,
) {
  serverSettingsPath ??= settingsPath;
  const windowId = window.webContents.id;
  windows.set(windowId, { window, origin: new URL(applicationUrl).origin });
  window.once("closed", () => windows.delete(windowId));
  if (registered) return;
  registered = true;
  // Agents reach the computer-use daemon only while it runs; bring it up with the app,
  // and update an existing Cua Driver once whenever Rubato launches on a new app version.
  // Defer past initial window/engine boot so older Windows machines do not spawn PowerShell/CLI checks mid-startup.
  const cuaSyncDelayMs = process.platform === "win32" ? 90_000 : 15_000;
  const cuaSyncTimer = setTimeout(() => {
    void syncCuaDriverWithAppUpdate({
      appVersion: electron.app.getVersion(),
      statePath: path.join(homedir(), ".rubato", "cua-driver-synced-version"),
      lockPath: path.join(homedir(), ".rubato", "desktop.sqlite"),
      installed: async () => (await cuaText(["--version"])).includes("cua-driver"),
      checkUpdate: async () => {
        const res = await cuaJson<{
          update_available?: boolean;
          current_version?: string;
          latest_version?: string;
        }>(["check-update", "--json", "--no-cache"], 15_000);
        if (!res) return null;
        const updateAvailable = res.update_available === true
          || (typeof res.latest_version === "string"
            && typeof res.current_version === "string"
            && res.latest_version !== res.current_version);
        return { updateAvailable };
      },
      applyUpdate: async () => {
        await cuaAction("cua-update");
        cuaLatestCache = undefined;
      },
      ensureRunning: async () => {
        if (!/daemon is running/.test(await cuaText(["status"]))) await startCua();
      },
    }).catch((error) => console.warn("Cua Driver auto-update:", error));
  }, cuaSyncDelayMs);
  cuaSyncTimer.unref?.();
  electron.ipcMain.handle(GET_CHANNEL, async (event) => {
    authorizedWindow(event);
    return readState(electron);
  });
  electron.ipcMain.handle(ACTION_CHANNEL, async (event, input: unknown) => {
    const owner = authorizedWindow(event);
    const { id, action } = (input ?? {}) as { id?: unknown; action?: unknown };
    if (!ACTIONS.includes(action as RubatoPermissionAction)) throw new Error("Invalid permission action");
    if (action === "relaunch") {
      // Screen Recording applies to this process only after a restart.
      electron.app.relaunch();
      electron.app.quit();
      return readState(electron);
    }
    if (action === "service-start") {
      if (process.platform !== "darwin") return readState(electron);
      if (!RUBATO_SERVICES.some((service) => service.id === id)) throw new Error("Invalid service");
      await startService(await rubatoHarness(serverSettingsPath), id as RubatoServiceId);
      return readState(electron);
    }
    if (action === "cua-repair") {
      if (process.platform !== "darwin" || !existsSync(CUA_BIN)) throw new Error("Cua Driver installation required");
      await repairRegistration(path.join(homedir(), ".rubato", "desktop.sqlite"), async () => {
        const { dialog } = await import("electron");
        const result = await dialog.showMessageBox(owner, {
          type: "warning", buttons: ["Cancel", "Repair registration"], defaultId: 0, cancelId: 0,
          message: "Clean up duplicate desktop-control entries?",
          detail: "Removes extra macOS entries only. Files and permissions stay unchanged.",
        });
        return result.response === 1;
      }, async () => (await diagnosticState(false))?.duplicate === true,
      async () => { await exec(CUA_BIN, ["doctor", "--fix"], { timeout: 15000 }); });
      return readState(electron);
    }
    if (typeof action === "string" && action.startsWith("cua-")) {
      await cuaAction(action as RubatoPermissionAction);
      return readState(electron);
    }
    if (process.platform !== "darwin") return readState(electron);
    if (!IDS.includes(id as RubatoPermissionId)) throw new Error("Invalid permission");
    const permission = id as RubatoPermissionId;
    if (action === "open") await openSettings(electron, permission, owner);
    else if (action === "reset") {
      await reset(electron, permission);
      await request(electron, permission, owner);
    } else await request(electron, permission, owner);
    return readState(electron);
  });
}
