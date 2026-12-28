// LiveKit publishes Windows and Linux archives, but no Darwin binary. Build the
// same verified tag on the Mac runner (its CPU stats dependency requires cgo).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildMacOsSttHelper } from "../../companion/call-agent/macos-stt/build.mjs";

export const CALL_VENDOR = "harness/companion/call-agent/vendor";
const livekit = "1.14.1";
const node = "24.22.1";
const github = "https://github.com/livekit/livekit";
const release = `${github}/releases/download/v${livekit}/livekit_${livekit}`;
const nodeRoot = `node-v${node}-darwin-arm64`;
export const callAssets = {
  "win32-x64": [{
    url: `${release}_windows_amd64.zip`,
    sha256: "e97e314cde8907ed0a99aebca43f569f9e1ddb0a04e995c37bd04c4acf202734",
    binary: "livekit/livekit-server.exe",
  }],
  "wsl-x64": [{
    url: `${release}_linux_amd64.tar.gz`,
    sha256: "29343c0fec9fd0ef87e68fd339eb7aae4b8c9c22217db7b5695bb0290f91eb54",
    binary: "livekit/livekit-server",
  }],
  "darwin-arm64": [{
    url: `${github}/archive/refs/tags/v${livekit}.tar.gz`,
    sha256: "89382b8770c6da8e1ee1f5b61144582b152fe42ecc12ccb35b7bba9508767f73",
    binary: "livekit/livekit-server",
  }, {
    url: `https://nodejs.org/dist/v${node}/${nodeRoot}.tar.gz`,
    sha256: "89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7",
    binary: "node/node",
  }],
};

/** Local helper binaries compiled from Rubato source during macOS packaging. */
export const callLocalBinaries = {
  "win32-x64": [],
  "wsl-x64": [],
  "darwin-arm64": [{ binary: "macos-stt/rubato-macos-stt" }],
};

/** All call-agent vendor binaries expected in a packaged bundle for `target`. */
export function callBundledBinaries(target) {
  return [...(callAssets[target] ?? []), ...(callLocalBinaries[target] ?? [])];
}

export function verifyCallAsset({ url, sha256 }, data) {
  const actual = createHash("sha256").update(data).digest("hex");
  if (actual !== sha256) throw new Error(`SHA-256 mismatch for ${url}: ${actual}`);
}

export async function prepareCallRuntime(target, parent = tmpdir()) {
  const assets = callAssets[target];
  if (!assets) throw new Error(`Unknown call runtime target: ${target}`);
  const vendor = await mkdtemp(path.join(parent, "call-runtime-"));
  const scratch = await mkdtemp(path.join(vendor, "download-"));
  // Git Bash's GNU tar cannot unpack ZIPs. Windows ships libarchive as tar.exe.
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32/tar.exe") : "tar";
  try {
    for (const asset of assets) {
      const { url, binary } = asset;
      const archive = path.join(scratch, path.basename(url));
      execFileSync("curl", ["-fsSL", "--retry", "3", "-o", archive, url], { stdio: "inherit" });
      verifyCallAsset(asset, await readFile(archive));
      const dest = path.join(vendor, binary);
      const dir = path.dirname(dest);
      await mkdir(dir);
      if (binary === "node/node") {
        execFileSync(tar, ["-xf", archive, "-C", scratch, `${nodeRoot}/bin/node`, `${nodeRoot}/LICENSE`]);
        await copyFile(path.join(scratch, nodeRoot, "bin/node"), dest);
        await copyFile(path.join(scratch, nodeRoot, "LICENSE"), path.join(dir, "LICENSE"));
      } else if (target === "darwin-arm64") {
        execFileSync(tar, ["-xf", archive, "-C", scratch]);
        const cwd = path.join(scratch, `livekit-${livekit}`);
        execFileSync("go", ["build", "-mod=readonly", "-trimpath", "-ldflags=-s -w", "-o", dest, "./cmd/server"], {
          cwd, stdio: "inherit",
          // Match the Node tarball, not the build runner's macOS version.
          env: {
            ...process.env, CGO_ENABLED: "1", GOOS: "darwin", GOARCH: "arm64",
            CGO_CFLAGS: "-O2 -mmacosx-version-min=13.5", MACOSX_DEPLOYMENT_TARGET: "13.5",
          },
        });
        await copyFile(path.join(cwd, "LICENSE"), path.join(dir, "LICENSE"));
      } else {
        execFileSync(tar, ["-xf", archive, "-C", dir, path.basename(dest), "LICENSE"]);
      }
      if (target !== "win32-x64") await chmod(dest, 0o755);
    }
    if (target === "darwin-arm64") {
      for (const { binary } of callLocalBinaries[target]) {
        buildMacOsSttHelper({
          output: path.join(vendor, binary),
          arch: "arm64",
          deploymentTarget: "13.5",
        });
      }
    }
    return vendor;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const target = process.argv[2];
  const vendor = await prepareCallRuntime(target);
  for (const { binary } of callBundledBinaries(target)) {
    execFileSync(path.join(vendor, binary), ["--version"], { stdio: "inherit", timeout: 15000 });
  }
  console.log(`RUBATO_CALL_RUNTIME_DIR=${vendor}`);
  if (process.env.GITHUB_ENV) await appendFile(process.env.GITHUB_ENV, `RUBATO_CALL_RUNTIME_DIR=${vendor}\n`);
}
