import { existsSync, readdirSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, posix as posixPath, win32 as win32Path } from "node:path";
import { spawnSync } from "node:child_process";

const MIN_MAJOR = 24;
const VERSION_IN_PATH = /(?:^|\/)v(\d+)\.(\d+)\.(\d+)(?:\/|$)/;

export function parseVersionText(text, bin) {
  const match = /^v(\d+)\.(\d+)\.(\d+)/.exec((text || "").trim());
  if (!match) return null;
  return {
    bin,
    text: `v${match[1]}.${match[2]}.${match[3]}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

// nvm 경로는 디렉터리 이름에 버전이 있다. 그 후보마다 node -v 를 띄우면
// 세션 시작이 후보 수만큼 늘어나서, 우리가 직접 나열한 nvm 루트 아래만
// 경로를 믿는다. homebrew 같은 다른 자리는 그대로 실행해 확인한다.
export function nvmVersionsRoot(home = homedir()) {
  return join(home, ".nvm/versions/node");
}

export function versionFromPath(bin, { nvmRoot = nvmVersionsRoot() } = {}) {
  const match = VERSION_IN_PATH.exec(bin);
  if (!match) return null;
  const root = nvmRoot.endsWith("/") ? nvmRoot : `${nvmRoot}/`;
  if (!bin.startsWith(root)) return null;
  return {
    bin,
    text: `v${match[1]}.${match[2]}.${match[3]}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function canonicalBin(bin) {
  try {
    return realpathSync(bin);
  } catch {
    return bin;
  }
}

export function versionOf(bin) {
  if (!existsSync(bin)) return null;
  const resolved = canonicalBin(bin);
  const fromPath = versionFromPath(bin) ?? versionFromPath(resolved);
  if (fromPath) return { ...fromPath, bin: resolved };
  const result = spawnSync(resolved, ["-v"], { encoding: "utf8" });
  if (result.status !== 0) return null;
  return parseVersionText(result.stdout, resolved);
}

export function runningNode(proc = process) {
  if (!proc?.execPath || !existsSync(proc.execPath)) return null;
  const parsed = parseVersionText(proc?.version, canonicalBin(proc.execPath));
  if (!parsed || parsed.major < MIN_MAJOR) return null;
  return parsed;
}

export function listNodeCandidates(home = homedir(), extra = [], { env = process.env, platform = process.platform } = {}) {
  const p = platform === "win32" ? win32Path : posixPath;
  const delim = platform === "win32" ? ";" : delimiter;
  const binName = platform === "win32" ? "node.exe" : "node";
  const pathEntries = Object.entries(env ?? {})
    .filter(([key]) => key.toUpperCase() === "PATH")
    .flatMap(([, value]) => String(value ?? "").split(delim))
    .map((dir) => dir.trim())
    .filter(Boolean)
    .map((dir) => p.join(dir, binName));

  if (platform === "win32") {
    const programFiles = env?.ProgramFiles || "C:\\Program Files";
    const localAppData = env?.LOCALAPPDATA || p.join(home, "AppData", "Local");
    const nvmSymlink = env?.NVM_SYMLINK;
    const fnmPath = env?.FNM_MULTISHELL_PATH;
    return [
      ...extra,
      ...pathEntries,
      ...(fnmPath ? [p.join(fnmPath, binName)] : []),
      ...(nvmSymlink ? [p.join(nvmSymlink, binName)] : []),
      p.join(programFiles, "nodejs", binName),
      p.join(localAppData, "Programs", "nodejs", binName),
    ].filter(Boolean);
  }

  const bins = [...extra, ...pathEntries, "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  const nvmRoot = nvmVersionsRoot(home);
  if (existsSync(nvmRoot)) {
    for (const name of readdirSync(nvmRoot)) {
      if (!name.startsWith("v")) continue;
      bins.unshift(join(nvmRoot, name, "bin/node"));
    }
  }
  return bins;
}

export function pickNode(candidates, { version = versionOf, accepts = (node) => node.major >= MIN_MAJOR } = {}) {
  const seen = new Set();
  const found = [];
  for (const bin of candidates) {
    const key = existsSync(bin) ? canonicalBin(bin) : bin;
    if (seen.has(key)) continue;
    seen.add(key);
    const parsed = version(bin);
    if (parsed && parsed.major >= MIN_MAJOR && accepts(parsed)) found.push(parsed);
  }
  found.sort((a, b) => {
    if (a.major === 24 && b.major !== 24) return -1;
    if (b.major === 24 && a.major !== 24) return 1;
    return b.major - a.major || b.minor - a.minor || b.patch - a.patch;
  });
  return found[0] ?? null;
}

export function nodeSatisfiesCandidate(versionText = process.version) {
  const match = /^v?(\d+)\.(\d+)/.exec(String(versionText));
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (major === 24 && minor >= 15) || major >= 26;
}

/** Search compatible binaries for the pi engine. */
export function selectNodeForEngine(engine, {
  running = runningNode(),
  candidates,
  version = versionOf,
} = {}) {
  const accepts = (node) => (engine !== "pi" && engine !== "stock-pi") || nodeSatisfiesCandidate(node.text);
  if (running && accepts(running)) return running;
  const bins = candidates ?? listNodeCandidates(undefined, [process.execPath]);
  const selected = pickNode(bins, { version, accepts });
  return selected ?? running ?? pickNode(bins, { version });
}

/**
 * Pick a standalone Node.js binary for short-lived Pi print/dream children.
 * Inside an Electron backend (even with ELECTRON_RUN_AS_NODE=1), process.execPath is still
 * the app bundle binary; on macOS, Pi's native modules can register it with loginwindow so
 * when the short-lived child exits, loginwindow terminates the real app's helpers too.
 */
export async function resolveStandaloneNodeForChild(env = process.env, platform = process.platform) {
  if (!process.versions.electron) return process.execPath;
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const remembered = await readFile(join(home, ".rubato-pi", "node-path"), "utf8").catch(() => "");
  const node = pickNode(listNodeCandidates(home, [remembered.trim()].filter(Boolean), { env, platform }), {
    accepts: (candidate) => nodeSatisfiesCandidate(candidate.text),
  });
  if (!node) throw new Error("Rubato child jobs need a standalone Node.js 24.15+ or 26+.");
  return node.bin;
}
