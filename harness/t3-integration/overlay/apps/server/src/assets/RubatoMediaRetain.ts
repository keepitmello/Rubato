// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- synchronous filesystem cache helper shared with companion home.mjs
// Shared retained-media cache for both companion rooms and general threads.
// Uses the exact same directory (~/.rubato/cache/retained-media) and SHA-256 key convention as
// harness/companion/media-retain.mjs, so media copied when a companion replies or when a general
// thread emits markdown images can be served seamlessly even after transient sources (.aside
// sessions, /tmp) are deleted. Files older than 7 days are vacuumed automatically.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const RETAINED_MEDIA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const RETAINED_MEDIA_MAX_BYTES = 50 * 1024 * 1024;
const VACUUM_INTERVAL_MS = 60 * 60 * 1000;

export const RETAINABLE_MEDIA_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".avif",
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".m4v",
]);

const MARKDOWN_IMAGE_RE = /!\[[^\]\n]*\]\((?:<(\/[^>\n]+)>|(\/[^\s)"'\n]+)(?:\s+["'][^"'\n]*["'])?)\)/g;

let lastVacuumAt = 0;

export interface RetainMediaOptions {
  readonly dir?: string;
  readonly maxAgeMs?: number;
  readonly maxBytes?: number;
  readonly now?: number;
  readonly force?: boolean;
}

export function retainedMediaDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.RUBATO_HOME?.trim() || path.join(homedir(), ".rubato");
  return path.join(home, "cache", "retained-media");
}

export function retainedMediaPath(sourcePath: string, dir = retainedMediaDir()): string {
  const normalized = path.resolve(sourcePath);
  const ext = path.extname(normalized).toLowerCase();
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
  return path.join(dir, `${digest}${ext}`);
}

export function extractAbsoluteMarkdownMediaPaths(text: string): string[] {
  if (!text.includes("![")) return [];
  const found = new Set<string>();
  for (const match of text.matchAll(MARKDOWN_IMAGE_RE)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (!raw || !path.isAbsolute(raw)) continue;
    if (RETAINABLE_MEDIA_EXTS.has(path.extname(raw).toLowerCase())) found.add(raw);
  }
  return [...found];
}

export function vacuumRetainedMedia(options: RetainMediaOptions = {}): number {
  const dir = options.dir ?? retainedMediaDir();
  const maxAgeMs = options.maxAgeMs ?? RETAINED_MEDIA_MAX_AGE_MS;
  const now = options.now ?? Date.now();
  if (!options.force && now - lastVacuumAt < VACUUM_INTERVAL_MS) return 0;
  lastVacuumAt = now;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(dir, entry.name);
    try {
      const info = statSync(full);
      if (now - info.mtimeMs > maxAgeMs) {
        unlinkSync(full);
        removed += 1;
      }
    } catch {
      // Ignore races with concurrent cleanup.
    }
  }
  return removed;
}

/** Copies an existing local media file into the retained cache. */
export function retainMediaFile(sourcePath: string, options: RetainMediaOptions = {}): string | null {
  const trimmed = sourcePath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return null;
  const normalized = path.resolve(trimmed);
  const ext = path.extname(normalized).toLowerCase();
  if (!RETAINABLE_MEDIA_EXTS.has(ext)) return null;

  const resolvedDir = path.resolve(options.dir ?? retainedMediaDir());
  if (normalized.startsWith(`${resolvedDir}${path.sep}`)) return normalized;

  const maxAgeMs = options.maxAgeMs ?? RETAINED_MEDIA_MAX_AGE_MS;
  const maxBytes = options.maxBytes ?? RETAINED_MEDIA_MAX_BYTES;
  const now = options.now ?? Date.now();

  let srcStat;
  try {
    srcStat = statSync(normalized);
  } catch {
    return null;
  }
  if (!srcStat.isFile() || srcStat.size > maxBytes) return null;

  const dest = retainedMediaPath(normalized, resolvedDir);
  try {
    mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    let needCopy = true;
    try {
      const dstStat = statSync(dest);
      if (dstStat.isFile() && dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
        needCopy = false;
        const stamp = new Date(now);
        utimesSync(dest, stamp, stamp);
      }
    } catch {
      // Destination does not exist yet.
    }
    if (needCopy) {
      const tmp = `${dest}.${process.pid}.${now}.tmp`;
      copyFileSync(normalized, tmp);
      const stamp = new Date(now);
      try {
        utimesSync(tmp, stamp, stamp);
      } catch {
        // best-effort
      }
      renameSync(tmp, dest);
    }
    vacuumRetainedMedia({ dir: resolvedDir, maxAgeMs, now });
    return dest;
  } catch {
    return null;
  }
}

/** Scans markdown text for local absolute image/media paths and retains every existing one. */
export function retainMarkdownMedia(text: string, options: RetainMediaOptions = {}): string[] {
  const retained: string[] = [];
  for (const filePath of extractAbsoluteMarkdownMediaPaths(text)) {
    const kept = retainMediaFile(filePath, options);
    if (kept) retained.push(kept);
  }
  return retained;
}

/** Looks up a retained fallback copy for a deleted source path within the 7-day retention window. */
export function findRetainedMediaFile(sourcePath: string, options: RetainMediaOptions = {}): string | null {
  const trimmed = sourcePath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return null;
  const normalized = path.resolve(trimmed);
  if (!RETAINABLE_MEDIA_EXTS.has(path.extname(normalized).toLowerCase())) return null;

  const resolvedDir = path.resolve(options.dir ?? retainedMediaDir());
  const maxAgeMs = options.maxAgeMs ?? RETAINED_MEDIA_MAX_AGE_MS;
  const now = options.now ?? Date.now();
  const dest = retainedMediaPath(normalized, resolvedDir);
  try {
    const info = statSync(dest);
    if (!info.isFile()) return null;
    if (now - info.mtimeMs > maxAgeMs) {
      try {
        unlinkSync(dest);
      } catch {
        // best-effort
      }
      return null;
    }
    return dest;
  } catch {
    return null;
  }
}
