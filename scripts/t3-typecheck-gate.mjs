#!/usr/bin/env node
// Typecheck gate for the Rubato-overlaid T3 workspace (web, desktop, server, mobile).
// `vp build` strips TypeScript without checking types, so contract mismatches
// like calling `.filter()` on a `{ environments }` hook return object pass the
// build and crash at runtime on `/`. This gate runs `effect-tsgo tsrs --noEmit`
// in parallel across `apps/web`, `apps/desktop`, `apps/server`, and `apps/mobile`, failing on:
//   1. Any diagnostic inside `apps/web/`, `apps/desktop/`, or `apps/mobile/` (overlay or upstream).
//   2. Any diagnostic inside any file added or modified by the Rubato overlay.
// Untouched upstream diagnostics outside those scopes are reported and ignored
// so upstream pin bumps do not break unrelated checks.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const overlayDir = path.join(repoRoot, 'harness', 't3-integration', 'overlay');
export const DEFAULT_PROJECTS = [
  { name: 'web', tsconfig: 'apps/web/tsconfig.json', strictPrefixes: ['apps/web/'] },
  { name: 'desktop', tsconfig: 'apps/desktop/tsconfig.json', strictPrefixes: ['apps/desktop/'] },
  { name: 'server', tsconfig: 'apps/server/tsconfig.json', strictPrefixes: [] },
  { name: 'mobile', tsconfig: 'apps/mobile/tsconfig.json', strictPrefixes: ['apps/mobile/'] },
];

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

export function classifyDiagnostics(diagnostics, ownedPaths, strictPrefixes = ['apps/web/']) {
  const blocking = [];
  const ignoredUpstream = [];
  for (const diag of diagnostics) {
    const rel = normalizeRelPath(diag.file);
    if (strictPrefixes.some((prefix) => rel.startsWith(prefix)) || ownedPaths.has(rel)) {
      blocking.push(diag);
    } else {
      ignoredUpstream.push(diag);
    }
  }
  return { blocking, ignoredUpstream };
}

function runTsgoProject(tsgoBin, t3Dir, project) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(
      tsgoBin,
      ['tsrs', '--noEmit', '--pretty', 'false', '-p', project.tsconfig],
      { cwd: t3Dir, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('close', (status) => {
      const combinedOutput = [stdout, stderr].filter(Boolean).join('\n');
      resolve({
        project,
        status: status ?? 1,
        combinedOutput,
        diagnostics: parseTypeScriptDiagnostics(combinedOutput),
        elapsedSec: ((Date.now() - started) / 1000).toFixed(1),
      });
    });
  });
}

function resolveT3Dir(argv) {
  const idx = argv.indexOf('--t3');
  if (idx >= 0 && argv[idx + 1]) return path.resolve(argv[idx + 1]);
  if (process.env.T3_SOURCE) return path.resolve(process.env.T3_SOURCE);
  return path.join(homedir(), '.rubato', 't3-source');
}

async function runCli(argv) {
  const t3Dir = resolveT3Dir(argv);
  const binName = process.platform === 'win32' ? 'effect-tsgo.cmd' : 'effect-tsgo';
  const tsgoBin = path.join(t3Dir, 'node_modules', '.bin', binName);

  if (!existsSync(tsgoBin)) {
    console.error(`[typecheck-gate] Missing ${tsgoBin}. Run pnpm install in ${t3Dir} first.`);
    process.exit(1);
  }

  const projects = DEFAULT_PROJECTS.filter((project) => existsSync(path.join(t3Dir, project.tsconfig)));
  if (projects.length === 0) {
    console.error(`[typecheck-gate] No target tsconfig.json found in ${t3Dir}.`);
    process.exit(1);
  }

  const started = Date.now();
  const ownedPaths = new Set([
    ...collectOverlayRelativePaths(overlayDir),
    ...collectModifiedT3Paths(t3Dir),
  ]);
  console.log(
    `[typecheck-gate] Running effect-tsgo tsrs --noEmit in parallel for ${projects.map((p) => p.name).join(', ')} in ${t3Dir}`,
  );

  const results = await Promise.all(projects.map((project) => runTsgoProject(tsgoBin, t3Dir, project)));
  const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);

  let totalBlocking = 0;
  let unexpectedFailure = false;
  const seenIgnored = new Set();
  const ignoredList = [];

  for (const res of results) {
    const { blocking, ignoredUpstream } = classifyDiagnostics(
      res.diagnostics,
      ownedPaths,
      res.project.strictPrefixes,
    );
    for (const diag of ignoredUpstream) {
      const key = `${diag.file}:${diag.line}:${diag.column}:${diag.code}`;
      if (!seenIgnored.has(key)) {
        seenIgnored.add(key);
        ignoredList.push(diag);
      }
    }
    if (blocking.length > 0) {
      totalBlocking += blocking.length;
      console.error(`\n[typecheck-gate] FAILED [${res.project.name}] (${res.elapsedSec}s): ${blocking.length} blocking error(s):`);
      for (const diag of blocking) {
        console.error(diag.rawLines.join('\n'));
      }
    } else if (res.status !== 0 && res.diagnostics.length === 0) {
      unexpectedFailure = true;
      console.error(`\n[typecheck-gate] FAILED [${res.project.name}]: effect-tsgo exited with status ${res.status} without structured diagnostics:`);
      console.error(res.combinedOutput.trim());
    } else {
      console.log(`[typecheck-gate]   ✓ ${res.project.name} (${res.elapsedSec}s)`);
    }
  }

  if (ignoredList.length > 0) {
    console.log(`[typecheck-gate] Ignored ${ignoredList.length} untouched upstream diagnostic(s):`);
    for (const diag of ignoredList) {
      console.log(`  - ${diag.file}(${diag.line},${diag.column}): ${diag.code} ${diag.message}`);
    }
  }

  if (totalBlocking > 0 || unexpectedFailure) {
    process.exit(1);
  }

  console.log(`[typecheck-gate] Passed (${projects.map((p) => p.name).join(' + ')}) with 0 blocking errors in ${elapsedSec}s.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error('[typecheck-gate] Unexpected failure:', err);
    process.exit(1);
  });
}
