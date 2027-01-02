import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_SESSION_PAGE_SIZE = 50;
export const MAX_SESSION_PAGE_SIZE = 200;

function integer(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function comparePath(a, b) {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

function includesQuery(info, query) {
  if (!query) return true;
  return [info.name, info.firstMessage, info.allMessagesText, info.cwd, info.id]
    .some((value) => String(value ?? "").toLowerCase().includes(query));
}

async function filesIn(directory, signal, includeSegments = false) {
  try {
    const entries = await readdir(directory, { withFileTypes: true, signal });
    const names = entries.map(entry => entry.name).filter(name => name.endsWith(".jsonl"));
    const files = names.map(name => join(directory, name));
    if (!includeSegments) return files;
    // In a cwd-specific or custom session folder, the writer puts older windows
    // one level below the live file. Read only its numbered segments, not other subfolders.
    const archives = new Set(names.map(name => name.slice(0, -6) + "-archive"));
    for (const entry of entries) {
      if (!entry.isDirectory() || !archives.has(entry.name)) continue;
      const dir = join(directory, entry.name);
      const segments = await readdir(dir, { withFileTypes: true, signal }).catch(() => []);
      for (const segment of segments) {
        if (segment.isFile() && /^\d{4,}\.jsonl$/.test(segment.name)) files.push(join(dir, segment.name));
      }
    }
    return files;
  }
  catch {
    return [];
  }
}

async function candidatePaths(root, includeSubdirectories, skipArchiveDirectories, signal) {
  const own = await filesIn(root, signal, !includeSubdirectories && !skipArchiveDirectories);
  if (!includeSubdirectories) return own;
  try {
    const entries = await readdir(root, { withFileTypes: true, signal });
    // The writer places immutable segments in <session>-archive next to <session>.jsonl.
    // /history reads those messages; /resume must offer only writable session files.
    const archiveDirs = new Set(skipArchiveDirectories
      ? entries.filter((entry) => entry.name.endsWith(".jsonl")).map((entry) => entry.name.slice(0, -6) + "-archive")
      : []);
    const directories = entries
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !archiveDirs.has(entry.name));
    const nested = (await Promise.all(directories.map((entry) =>
      filesIn(join(root, entry.name), signal, entry.isDirectory() && !skipArchiveDirectories)))).flat();
    return [...own, ...nested];
  }
  catch {
    return own;
  }
}

async function discoverCandidates({ root, includeSubdirectories, skipArchiveDirectories, readHeader, acceptHeader, signal }) {
  const paths = await candidatePaths(root, includeSubdirectories, skipArchiveDirectories, signal);
  // A large profile must not open every header simultaneously: EMFILE looks
  // just like an unreadable transcript and silently removes valid sessions.
  const candidates = await loadItems(paths, async (path) => {
    const [stats, header] = await Promise.all([stat(path), Promise.resolve().then(() => readHeader(path))]);
    return header && acceptHeader(header) ? { path, mtimeMs: stats.mtimeMs } : undefined;
  }, undefined, 0, paths.length, signal);
  return candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || comparePath(a, b));
}

async function loadItems(items, read, onProgress, progressOffset, progressTotal, signal) {
  let next = 0;
  let loaded = 0;
  const results = new Array(items.length);
  const worker = async () => {
    while (next < items.length) {
      signal?.throwIfAborted();
      const index = next++;
      try {
        results[index] = await read(items[index], signal);
      }
      catch {
        signal?.throwIfAborted();
        results[index] = undefined;
      }
      loaded += 1;
      onProgress?.(progressOffset + loaded, progressTotal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, items.length) }, worker));
  return results.filter(Boolean);
}

// One picker scope owns this order until refresh or close. Only path metadata survives
// across pages; each page still uses its own live file reader and abort signal.
export class SessionCatalogOrder {
  #candidates;
  discover(options) {
    return this.#candidates ??= discoverCandidates(options);
  }
}

/**
 * Discover all candidate headers/stat metadata, then parse only the requested
 * page. A non-empty search deliberately scans candidates because message text
 * is not indexed; callers still receive a bounded result page.
 */
export async function createSessionCatalogPager({
  root,
  includeSubdirectories = false,
  skipArchiveDirectories = false,
  readHeader,
  acceptHeader = () => true,
  buildInfo,
  onProgress,
  signal,
  order,
}) {
  if (typeof readHeader !== "function" || typeof buildInfo !== "function") {
    throw new TypeError("session catalog requires header and info readers");
  }
  const options = { root, includeSubdirectories, skipArchiveDirectories, readHeader, acceptHeader, signal };
  const candidates = await (order instanceof SessionCatalogOrder ? order.discover(options) : discoverCandidates(options));
  const read = (candidate) => buildInfo(candidate.path, signal);
  return (page = {}) => readCatalogPage(candidates, read, onProgress, signal, page);
}

export async function listSessionCatalogPage(options) {
  const readPage = await createSessionCatalogPager({ ...options, order: options.page?.order });
  return readPage(options.page);
}

async function readCatalogPage(candidates, read, onProgress, signal, page) {
  const offset = integer(page.offset, 0);
  const limit = Math.min(MAX_SESSION_PAGE_SIZE, Math.max(1, integer(page.limit, DEFAULT_SESSION_PAGE_SIZE)));
  const query = String(page.query ?? "").trim().toLowerCase();
  if (query) {
    const infos = await loadItems(candidates, read, onProgress, 0, candidates.length, signal);
    const matches = infos.filter((info) => includesQuery(info, query));
    const sessions = matches.slice(offset, offset + limit);
    return {
      sessions,
      total: matches.length,
      offset,
      hasMore: offset + sessions.length < matches.length,
    };
  }

  const selected = candidates.slice(offset, offset + limit);
  const sessions = await loadItems(selected, read, onProgress, offset, candidates.length, signal);
  return {
    sessions,
    total: candidates.length,
    offset,
    hasMore: offset + selected.length < candidates.length,
  };
}
