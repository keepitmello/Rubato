// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- shared filesystem cache with companion home.mjs
// Shared retained-media cache for both companion rooms and general threads.
// Uses the exact same directory (~/.rubato/cache/retained-media) and SHA-256 key convention as
// harness/companion/media-retain.mjs, so media copied when a companion replies or when a general
// thread emits markdown images can be served seamlessly even after transient sources (.aside
// sessions, /tmp) are deleted. Files older than 7 days are vacuumed automatically.
import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream, readdirSync, statSync, unlinkSync } from "node:fs";
import { mkdir, open, readdir, rename, stat, unlink, utimes } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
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

const lastVacuumAt = new Map<string, number>();
const pending = new Map<string, Promise<void>>();
const waiting: Array<() => void> = [];
let active = 0;
const MAX_ACTIVE = 4;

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

function claimVacuum(dir: string, now: number, force = false): boolean {
  const last = lastVacuumAt.get(dir);
  if (!force && last !== undefined && now - last < VACUUM_INTERVAL_MS) return false;
  lastVacuumAt.set(dir, now);
  return true;
}

// Explicit maintenance callers expect a synchronous count. Server requests never use this path.
export function vacuumRetainedMedia(options: RetainMediaOptions = {}): number {
  const dir = options.dir ?? retainedMediaDir();
  const maxAgeMs = options.maxAgeMs ?? RETAINED_MEDIA_MAX_AGE_MS;
  const now = options.now ?? Date.now();
  if (!claimVacuum(dir, now, options.force)) return 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.endsWith(".tmp")) continue;
    const full = path.join(dir, entry.name);
    try {
      const info = statSync(full);
      if (!pending.has(full) && now - info.mtimeMs > maxAgeMs) {
        unlinkSync(full);
        removed += 1;
      }
    } catch {
      // Ignore races with concurrent cleanup.
    }
  }
  return removed;
}

async function vacuumHourly(dir: string, now: number, maxAgeMs: number) {
  if (!claimVacuum(dir, now)) return;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith(".tmp")) continue;
    const file = path.join(dir, entry.name);
    if (pending.has(file)) continue;
    try {
      const info = await stat(file);
      if (!pending.has(file) && now - info.mtimeMs > maxAgeMs) await unlink(file);
    } catch {
      // Another process can remove an expired copy first.
    }
  }
}

async function retain(source: string, dest: string, options: RetainMediaOptions) {
  // Pin the transient source before waiting on cache directory creation or destination checks.
  // A markdown path may name a FIFO; never tie up a filesystem worker waiting for a writer.
  const handle = await open(source, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  const dir = path.dirname(dest);
  const now = options.now ?? Date.now();
  const stamp = new Date(now);
  try {
    const src = await handle.stat();
    if (!src.isFile() || src.size > (options.maxBytes ?? RETAINED_MEDIA_MAX_BYTES)) return;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const dst = await stat(dest).catch(() => null);
    if (dst?.isFile() && dst.size === src.size && dst.mtimeMs >= src.mtimeMs) {
      await utimes(dest, stamp, stamp);
    } else {
      const tmp = `${dest}.${randomUUID()}.tmp`;
      try {
        await pipeline(
          handle.createReadStream({ end: Math.max(0, src.size - 1) }),
          createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
        );
        if ((await stat(tmp)).size !== src.size) throw new Error("Media changed during retention");
        await utimes(tmp, stamp, stamp);
        await rename(tmp, dest);
      } catch (error) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
    }
  } finally {
    await handle.close();
  }
  await vacuumHourly(dir, now, options.maxAgeMs ?? RETAINED_MEDIA_MAX_AGE_MS);
}

async function enqueue(source: string, dest: string, options: RetainMediaOptions) {
  if (active >= MAX_ACTIVE) await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
  try {
    await retain(source, dest, options);
  } catch {
    // Best effort: a missing source or a full cache must not fail the server request.
  } finally {
    pending.delete(dest);
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/** Wait for queued writes and cleanup before inspecting or tearing down a cache. */
export async function drainMediaRetention(): Promise<void> {
  await Promise.all(pending.values());
}

/** Return the queued destination. Only findRetainedMediaFile confirms a published copy. */
export function retainMediaFile(sourcePath: string, options: RetainMediaOptions = {}): string | null {
  const trimmed = sourcePath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return null;
  const normalized = path.resolve(trimmed);
  const ext = path.extname(normalized).toLowerCase();
  if (!RETAINABLE_MEDIA_EXTS.has(ext)) return null;

  const resolvedDir = path.resolve(options.dir ?? retainedMediaDir());
  if (normalized.startsWith(`${resolvedDir}${path.sep}`)) return normalized;

  const dest = retainedMediaPath(normalized, resolvedDir);
  if (!pending.has(dest)) pending.set(dest, enqueue(normalized, dest, options));
  return dest;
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
