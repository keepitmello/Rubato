// Supervised child process for heavy dream phases (transcript/work-note extraction, home snapshot,
// and bring-home diff/merge) so the 512MB resident dream worker thread never holds large JSONL
// buffers or a full copy of the companion home in memory.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { collectGarden, recordHash } from './gardener.mjs';
import {
  bringHome,
  dreamWritable,
  exportTranscript,
  exportWorkNotes,
  guardResidentMemory,
  materialize,
  snapshot,
  writeJson,
} from './dream.mjs';

function runExport(req) {
  const transcript = exportTranscript(req.files ?? [], req.sinceMs, {
    budgetChars: req.budgetChars, garden: req.garden, untilMs: req.untilMs,
  });
  let wroteTranscript = false;
  if (transcript.messages > 0 && req.transcriptPath) {
    mkdirSync(path.dirname(req.transcriptPath), { recursive: true, mode: 0o700 });
    writeFileSync(req.transcriptPath, transcript.markdown, { mode: 0o600 });
    wroteTranscript = true;
  }
  const workNotes = exportWorkNotes(req.env ?? {}, req.workNotesPath, req.files ?? []);
  return {
    transcript: {
      messages: transcript.messages,
      turns: transcript.turns,
      typedRanges: transcript.typedRanges,
      coveredThrough: transcript.coveredThrough ?? null,
      truncated: Boolean(transcript.truncated),
      wroteFile: wroteTranscript,
    },
    workNotes,
  };
}

function runSnapshot(req) {
  const started = snapshot(req.home, req.env ?? {});
  materialize(req.workHome, started);
  materialize(req.baseDir, started);
  return { count: started.size };
}

function runBringHome(req) {
  const env = req.env ?? {};
  const base = existsSync(req.baseDir) ? snapshot(req.baseDir, env) : new Map();
  const dreamed = existsSync(req.workHome) ? snapshot(req.workHome, env) : new Map();
  const writable = dreamWritable(env);
  const promptFiles = new Set(Object.values(JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES || '{}'))
    .map(file => path.relative(req.home, file).split(path.sep).join('/')));
  const garden = req.garden && collectGarden({
    base, a: dreamed, b: req.continuityHome ? snapshot(req.continuityHome, env) : base, garden: req.garden,
    extraRecord: file => !/^(memory|notes|prompt)\//.test(file) && !promptFiles.has(file) && writable(file),
  });
  const resident = req.resident;
  const outcome = bringHome({
    home: req.home,
    base,
    dreamed: garden?.dreamed ?? dreamed,
    mergedInto: req.garden?.result.mergedInto,
    scratch: req.runDir,
    writable,
    guard: (rel, live, next) => (rel === resident ? guardResidentMemory(live, next) : undefined),
  });
  if (garden) {
    outcome.refused.push(...garden.refused);
    outcome.guarded.push(...garden.guarded);
    outcome.audit = garden.audit;
    outcome.edits = outcome.applied.filter(rel => garden.areas.includes(rel)).length;
    outcome.editedRecords = Object.fromEntries(outcome.applied
      .filter(rel => /\/\d{4}-\d\d-\d\d\.md$/.test(rel) && garden.dreamed.has(rel))
      .map(rel => [rel, recordHash(garden.dreamed.get(rel))]));
  }
  return outcome;
}

const [mode, reqPath, resPath] = process.argv.slice(2);
if (!mode || !reqPath || !resPath) {
  process.stderr.write('usage: worker-child.mjs <export|snapshot|bring-home> <req.json> <res.json>\n');
  process.exit(2);
}

try {
  const req = JSON.parse(readFileSync(reqPath, 'utf8'));
  let res;
  if (mode === 'export') res = runExport(req);
  else if (mode === 'snapshot') res = runSnapshot(req);
  else if (mode === 'bring-home') res = runBringHome(req);
  else throw new Error(`unknown dream worker-child mode: ${mode}`);
  writeJson(resPath, res);
} catch (error) {
  process.stderr.write(`${error?.stack || error?.message || String(error)}\n`);
  process.exit(1);
}
