#!/usr/bin/env node
// Policy gate: forbid tests that assert hardcoded wording/prose inside repo
// prompt (.pi.md), skill (SKILL.md), persona, or library markdown files.
//
// Structural tests (checking that a composer includes a file's contents verbatim,
// testing runtime hooks with temp fixtures, or testing runtime injection outputs)
// are allowed. Asserting regexes or literal phrases on bundled markdown prose is not.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_FILE_RE = /\.test\.(?:mjs|js|ts|tsx)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.build']);

// Paths that clearly read from a temp/test output directory rather than repo source markdown.
const TEMP_READ_RE = /\b(?:personalPiecePath|basePiecePath|tempHome|tmpdir|outDir|dest|destSkills|agentsSkillsDir|bundledSkillDir|bundledDir|winSkillDir|rubatoDir|paths\.synced|fixture\.home|file\s*\(|join\s*\(\s*dir\s*,)/;

// Reading a bundled repo prompt/skill/persona/library markdown file.
const REPO_MD_TARGET = '(?:\\.pi\\.md|SKILL\\.md|persona\\.md|\\bpersona\\b|PROMPTING_STANDARD|docs\\/library\\/|defaultsDir|promptsDir|productSkillsDir|companionSkillsDir|appsSkillPath|harnessDir|\\bbundled\\b)';
const REPO_MD_READ_EXPR = `(?:readFileSync|readFile|read|productSkill)\\s*\\([^\\n]*?${REPO_MD_TARGET}[^\\n]*?\\)`;
const REPO_MD_READ_RE = new RegExp(REPO_MD_READ_EXPR);

// Inline assertion directly wrapping a repo markdown read.
const INLINE_PROSE_ASSERT_RE = new RegExp(
  `(?:assert\\.(?:match|doesNotMatch)\\s*\\(\\s*${REPO_MD_READ_EXPR}[^\\n]*?,|expect\\s*\\(\\s*${REPO_MD_READ_EXPR}[^\\n]*?\\)\\s*\\.(?:toMatch|toContain)\\s*\\()`,
);

function walkTests(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTests(full, out);
    else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) out.push(full);
  }
  return out;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scan source text of a single test file and return an array of
 * `{ line, reason, snippet }` violations.
 */
export function scanTestSource(source) {
  const lines = source.split(/\r?\n/);
  const violations = [];
  // Track variable names currently holding text read from a repo markdown file.
  const mdVars = new Map(); // name -> { line }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    // Reset local variable tracking at top-level test() / it() boundaries.
    if (/^(?:test|it)\s*\(/.test(trimmed)) {
      mdVars.clear();
    }

    // 1. Direct inline assertion on a repo markdown read.
    if (INLINE_PROSE_ASSERT_RE.test(line) && !TEMP_READ_RE.test(line)) {
      violations.push({
        line: lineNo,
        reason: 'Direct wording/regex assertion on a repo prompt or skill markdown file',
        snippet: trimmed.slice(0, 140),
      });
      continue;
    }

    // 2. Variable assignment reading a repo markdown file.
    if (REPO_MD_READ_RE.test(line) && !TEMP_READ_RE.test(line)) {
      const assign = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/);
      if (assign) {
        mdVars.set(assign[1], { line: lineNo });
        continue;
      }
    }

    // 3. Derived variable from a tracked md var (e.g. `let checked = text;`).
    if (mdVars.size > 0) {
      const derived = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\b/);
      if (derived && mdVars.has(derived[2]) && !/\.(?:match|replace|split|slice)\(/.test(line)) {
        mdVars.set(derived[1], { line: lineNo });
      }
    }

    // 4. Hardcoded wording/regex assertions against any tracked repo-markdown variable.
    for (const [varName] of mdVars) {
      const v = escapeRegExp(varName);
      const matchCall = new RegExp(`assert\\.(?:match|doesNotMatch)\\s*\\(\\s*${v}\\s*,`);
      const expectCall = new RegExp(`expect\\s*\\(\\s*${v}\\s*\\)\\s*\\.(?:toMatch|toContain)\\s*\\(`);
      const includesLiteral = new RegExp(
        `(?:assert\\.(?:ok|equal|strictEqual)|expect)\\s*\\([^\\n]*\\b${v}\\.includes\\s*\\(\\s*(?:['"\`]|String\\.raw|token|term)`,
      );
      if (matchCall.test(line) || expectCall.test(line) || includesLiteral.test(line)) {
        violations.push({
          line: lineNo,
          reason: `Hardcoded wording/prose assertion on repo markdown variable '${varName}'`,
          snippet: trimmed.slice(0, 140),
        });
        break;
      }
    }
  }
  return violations;
}

export function checkRepo(repoRoot) {
  const roots = ['harness', 'packages']
    .map((dir) => path.join(repoRoot, dir))
    .filter((dir) => {
      try { return statSync(dir).isDirectory(); } catch { return false; }
    });
  const files = roots.flatMap((dir) => walkTests(dir)).sort();
  const results = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const violations = scanTestSource(source);
    if (violations.length > 0) {
      results.push({ file: path.relative(repoRoot, file).split(path.sep).join('/'), violations });
    }
  }
  return { filesScanned: files.length, results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { filesScanned, results } = checkRepo(repoRoot);
  if (results.length > 0) {
    console.error('FAIL: Prose/wording assertion tests on repo prompt or skill markdown files are forbidden.\n' +
      'Test runtime behavior or structural composition instead of matching phrases in .pi.md / SKILL.md files.\n');
    for (const { file, violations } of results) {
      for (const v of violations) {
        console.error(`  ${file}:${v.line} — ${v.reason}`);
        console.error(`    ${v.snippet}`);
      }
    }
    process.exit(1);
  }
  console.log(`PASS: check-no-prose-tests (${filesScanned} test files scanned, 0 violations)`);
}
