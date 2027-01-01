#!/usr/bin/env node
// Typecheck gate for the Rubato-overlaid T3 web app.
// `vp build` strips TypeScript without checking types, so contract mismatches
// like calling `.filter()` on a `{ environments }` hook return object pass the
// build and crash at runtime on `/`. This gate runs `effect-tsgo tsc --noEmit`
// on `apps/web/tsconfig.json` and fails on:
//   1. Any diagnostic inside `apps/web/` (overlay or upstream).
//   2. Any diagnostic inside any file added or modified by the Rubato overlay.
// Untouched upstream diagnostics outside `apps/web/` are reported and ignored
// so upstream pin bumps do not break unrelated checks.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const overlayDir = path.join(repoRoot, 'harness', 't3-integration', 'overlay');

const DIAGNOSTIC_HEADER_RE = /^([^\s(][^(]*?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.*)$/;

export function normalizeRelPath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function parseTypeScriptDiagnostics(output) {
  const diagnostics = [];
  const lines = String(output || '').split(/\r?\n/);
  let current = null;

  for (const line of lines) {
    const match = DIAGNOSTIC_HEADER_RE.exec(line);
    if (match) {
      if (current) diagnostics.push(current);
      current = {
        file: normalizeRelPath(match[1]),
        line: Number(match[2]),
        column: Number(match[3]),
        code: match[4],
        message: match[5],
        rawLines: [line],
      };
    } else if (current && (line.startsWith('  ') || line.startsWith('\t'))) {
      current.rawLines.push(line);
    } else if (current && line.trim() === '') {
      diagnostics.push(current);
      current = null;
    } else if (current) {
      diagnostics.push(current);
      current = null;
    }
  }
  if (current) diagnostics.push(current);
  return diagnostics;
}

export function collectOverlayRelativePaths(rootDir = overlayDir) {
  const files = new Set();
  if (!existsSync(rootDir)) return files;
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        files.add(normalizeRelPath(rel));
      }
    }
  };
  walk(rootDir, '');
  return files;
}

export function collectModifiedT3Paths(t3Dir) {
  const files = new Set();
  if (!existsSync(path.join(t3Dir, '.git'))) return files;
  try {
    const out = execFileSync('git', ['-C', t3Dir, 'status', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const raw of out.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      // Porcelain format: XY <path> or XY <old> -> <new>
      const body = raw.slice(3).trim();
      const arrow = body.lastIndexOf(' -> ');
      const rel = arrow >= 0 ? body.slice(arrow + 4) : body;
      files.add(normalizeRelPath(rel.replace(/^"|"$/g, '')));
    }
  } catch {
    // Ignore git inspection failures; overlayDir paths still apply.
  }
  return files;
}

export function classifyDiagnostics(diagnostics, ownedPaths) {
  const blocking = [];
  const ignoredUpstream = [];
  for (const diag of diagnostics) {
    const rel = normalizeRelPath(diag.file);
    if (rel.startsWith('apps/web/') || ownedPaths.has(rel)) {
      blocking.push(diag);
    } else {
      ignoredUpstream.push(diag);
    }
  }
  return { blocking, ignoredUpstream };
}

function resolveT3Dir(argv) {
  const idx = argv.indexOf('--t3');
  if (idx >= 0 && argv[idx + 1]) return path.resolve(argv[idx + 1]);
  if (process.env.T3_SOURCE) return path.resolve(process.env.T3_SOURCE);
  return path.join(homedir(), '.rubato', 't3-source');
}

function runCli(argv) {
  const t3Dir = resolveT3Dir(argv);
  const binName = process.platform === 'win32' ? 'effect-tsgo.cmd' : 'effect-tsgo';
  const tsgoBin = path.join(t3Dir, 'node_modules', '.bin', binName);
  const tsconfigPath = path.join(t3Dir, 'apps', 'web', 'tsconfig.json');

  if (!existsSync(tsgoBin)) {
    console.error(`[typecheck-gate] Missing ${tsgoBin}. Run pnpm install in ${t3Dir} first.`);
    process.exit(1);
  }
  if (!existsSync(tsconfigPath)) {
    console.error(`[typecheck-gate] Missing ${tsconfigPath}.`);
    process.exit(1);
  }

  const started = Date.now();
  console.log(`[typecheck-gate] Running effect-tsgo tsc --noEmit -p apps/web/tsconfig.json in ${t3Dir}`);
  const result = spawnSync(tsgoBin, ['tsc', '--noEmit', '--pretty', 'false', '-p', 'apps/web/tsconfig.json'], {
    cwd: t3Dir,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });

  const combinedOutput = [result.stdout || '', result.stderr || ''].filter(Boolean).join('\n');
  const diagnostics = parseTypeScriptDiagnostics(combinedOutput);
  const ownedPaths = new Set([
    ...collectOverlayRelativePaths(overlayDir),
    ...collectModifiedT3Paths(t3Dir),
  ]);
  const { blocking, ignoredUpstream } = classifyDiagnostics(diagnostics, ownedPaths);
  const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);

  if (ignoredUpstream.length > 0) {
    console.log(`[typecheck-gate] Ignored ${ignoredUpstream.length} untouched upstream diagnostic(s) outside apps/web:`);
    for (const diag of ignoredUpstream) {
      console.log(`  - ${diag.file}(${diag.line},${diag.column}): ${diag.code} ${diag.message}`);
    }
  }

  if (blocking.length > 0) {
    console.error(`\n[typecheck-gate] FAILED: ${blocking.length} blocking TypeScript error(s) in apps/web or Rubato overlay (${elapsedSec}s):`);
    for (const diag of blocking) {
      console.error(diag.rawLines.join('\n'));
    }
    process.exit(1);
  }

  if (result.status !== 0 && diagnostics.length === 0) {
    console.error(`\n[typecheck-gate] FAILED: effect-tsgo exited with status ${result.status} without structured diagnostics:`);
    console.error(combinedOutput.trim());
    process.exit(result.status || 1);
  }

  console.log(`[typecheck-gate] Passed with 0 blocking errors in ${elapsedSec}s.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv.slice(2));
}
