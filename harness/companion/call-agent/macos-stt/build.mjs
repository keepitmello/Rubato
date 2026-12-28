#!/usr/bin/env node
// Compiles Rubato's official macOS on-device speech recognition helper (main.swift).
// Probes the active Swift SDK to enable Apple's macOS 26 SpeechAnalyzer/SpeechTranscriber
// API when built on Xcode 26 / CLT 26 (e.g. desktop-release macos-26), while compiling
// cleanly with the official SFSpeechRecognizer on-device fallback on older SDKs (e.g. 15.4).
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MACOS_STT_SOURCE = path.join(HERE, 'main.swift');
export const DEFAULT_MACOS_STT_OUTPUT = path.resolve(HERE, '..', 'vendor', 'macos-stt', 'rubato-macos-stt');
export const DEFAULT_DEPLOYMENT_TARGET = '13.5';

const SPEECH_ANALYZER_PROBE_SWIFT = `import Speech
@available(macOS 26.0, *)
func _probe(_: SpeechAnalyzer.Type, _: SpeechTranscriber.Type, _: AssetInventory.Type) {}
`;

/** Check whether the active Swift SDK exposes Apple's official macOS 26 SpeechAnalyzer API. */
export function sdkSupportsSpeechAnalyzer({
  swiftc = 'swiftc',
  arch = process.arch === 'x64' ? 'x86_64' : 'arm64',
  deploymentTarget = DEFAULT_DEPLOYMENT_TARGET,
  env = process.env,
} = {}) {
  if (process.platform !== 'darwin') return false;
  const scratch = mkdtempSync(path.join(tmpdir(), 'rubato-stt-sdk-probe-'));
  try {
    const probeFile = path.join(scratch, 'probe.swift');
    writeFileSync(probeFile, SPEECH_ANALYZER_PROBE_SWIFT, 'utf8');
    execFileSync(swiftc, [
      '-typecheck',
      '-target', `${arch}-apple-macosx${deploymentTarget}`,
      probeFile,
    ], { env, stdio: 'pipe', timeout: 120000 });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Build the macOS on-device speech helper binary and return build metadata. */
export function buildMacOsSttHelper({
  output = DEFAULT_MACOS_STT_OUTPUT,
  arch = process.arch === 'x64' ? 'x86_64' : 'arm64',
  deploymentTarget = DEFAULT_DEPLOYMENT_TARGET,
  swiftc = 'swiftc',
  env = process.env,
  speechAnalyzer = undefined,
} = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('rubato-macos-stt can only be built on macOS');
  }
  const resolvedOut = path.resolve(output);
  mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const hasSpeechAnalyzer = speechAnalyzer ?? sdkSupportsSpeechAnalyzer({ swiftc, arch, deploymentTarget, env });
  const args = [
    '-O',
    '-target', `${arch}-apple-macosx${deploymentTarget}`,
    '-framework', 'Foundation',
    '-framework', 'AVFoundation',
    '-framework', 'CoreMedia',
    '-framework', 'Speech',
    ...(hasSpeechAnalyzer ? ['-DMACOS_SPEECH_ANALYZER'] : []),
    MACOS_STT_SOURCE,
    '-o', resolvedOut,
  ];
  execFileSync(swiftc, args, { env, stdio: 'inherit', timeout: 120000 });
  chmodSync(resolvedOut, 0o755);
  return {
    binary: resolvedOut,
    arch,
    deploymentTarget,
    speechAnalyzer: hasSpeechAnalyzer,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' || arg === '-o') opts.output = argv[++i];
    else if (arg === '--arch') opts.arch = argv[++i];
    else if (arg === '--deployment-target') opts.deploymentTarget = argv[++i];
    else if (arg === '--probe-sdk') opts.probeOnly = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node build.mjs [--out <path>] [--arch arm64|x86_64] [--deployment-target 13.5] [--probe-sdk]');
    process.exit(0);
  }
  if (opts.probeOnly) {
    const supported = sdkSupportsSpeechAnalyzer(opts);
    console.log(JSON.stringify({ speechAnalyzer: supported }));
    process.exit(0);
  }
  const result = buildMacOsSttHelper(opts);
  console.log(JSON.stringify(result));
}
