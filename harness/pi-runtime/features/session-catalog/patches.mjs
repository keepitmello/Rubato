import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";
const CATALOG_IMPORT = 'import { listSessionCatalogPage } from "../rubato-features/session-catalog/catalog.mjs";';

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[session-catalog:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[session-catalog:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) {
    throw new Error(`[session-catalog:${label}] expected anchor is missing (already patched)`);
  }
}

function patch(path, preimageSha256, apply) {
  return Object.freeze({
    id: `session-catalog:${path}`,
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path,
    preimageSha256,
    apply,
  });
}

function patchSessionManagerRuntime(source) {
  unpatched(source, CATALOG_IMPORT, "session-manager");
  let next = replaceOnce(
    source,
    'import { createBranchSummaryMessage, createCompactionSummaryMessage, createCustomMessage, } from "./messages.js";',
    `import { createBranchSummaryMessage, createCompactionSummaryMessage, createCustomMessage, } from "./messages.js";\n${CATALOG_IMPORT}`,
    "catalog-import",
  );
  // Stock 1.0 writes the file at the first user message itself (_hasConversation, #10000),
  // which is the rule Rubato used to patch in; nothing to change here any more.
  // Rolling back memory is half of it; the file must lose the failed write too. A failed
  // first flush left an empty file behind, so every later "wx" open hit EEXIST until a
  // restart. A failed append can leave a torn line without a newline; the next append
  // glued onto it, the reader skipped the joined line, and the entry after it pointed at
  // a parent the file no longer had. truncate and unlink need no free space.
  next = replaceOnce(
    next,
    `import { appendFileSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readSync, statSync, writeFileSync, } from "fs";`,
    `import { appendFileSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, truncateSync, writeFileSync, } from "fs";`,
    "file-rollback-imports",
  );
  next = replaceOnce(
    next,
    `            const fd = openSync(this.sessionFile, "wx");
            try {
                for (const e of this.fileEntries) {
                    writeFileSync(fd, \`\${JSON.stringify(e)}\\n\`);
                }
            }
            finally {
                closeSync(fd);
            }
            this.flushed = true;
        }
        else {
            appendFileSync(this.sessionFile, \`\${JSON.stringify(entry)}\\n\`);
        }`,
    `            const fd = openSync(this.sessionFile, "wx");
            try {
                for (const e of this.fileEntries) {
                    writeFileSync(fd, \`\${JSON.stringify(e)}\\n\`);
                }
            }
            catch (error) {
                closeSync(fd);
                rmSync(this.sessionFile, { force: true });
                throw error;
            }
            closeSync(fd);
            this.flushed = true;
        }
        else {
            this._appendLine(entry);
        }`,
    "file-rollback-first-flush",
  );
  // Stock rolls back the in-memory leaf. A short filesystem write can still leave a
  // partial JSON record, so roll the file back to its previous byte length as well.
  next = replaceOnce(
    next,
    `    _appendEntry(entry) {`,
    `    _appendLine(entry) {
        const length = statSync(this.sessionFile, { throwIfNoEntry: false })?.size ?? 0;
        try {
            appendFileSync(this.sessionFile, \`\${JSON.stringify(entry)}\\n\`);
        }
        catch (error) {
            try {
                truncateSync(this.sessionFile, length);
            }
            catch { }
            throw error;
        }
    }
    _appendEntry(entry) {`,
    "append-rollback",
  );
  next = replaceOnce(
    next,
    `    static async listAll(sessionDirOrOnProgress, onProgressOrSignal, signal) {`,
    `    static async listPage(cwd, sessionDir, onProgress, page = {}, signal) {
        const resolvedCwd = resolvePath(cwd);
        const encoded = getDefaultSessionDirPath(cwd);
        const sessionsRoot = getSessionsDir();
        const dir = sessionDir ? normalizePath(sessionDir) : encoded;
        const defaultTree = !sessionDir || dir === encoded || dir === sessionsRoot;
        return listSessionCatalogPage({
            root: defaultTree ? sessionsRoot : dir,
            includeSubdirectories: defaultTree,
            skipArchiveDirectories: true,
            readHeader: readSessionHeaderForDiscovery,
            acceptHeader: (header) => sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd),
            buildInfo: buildSessionInfo,
            onProgress,
            page,
            signal,
        });
    }
    static async listAllPage(sessionDirOrProgress, progressOrPage, pageOrSignal, signal) {
        const customSessionDir = typeof sessionDirOrProgress === "string" ? normalizePath(sessionDirOrProgress) : undefined;
        const progress = typeof sessionDirOrProgress === "function" ? sessionDirOrProgress : progressOrPage;
        const page = typeof sessionDirOrProgress === "function" ? progressOrPage : pageOrSignal;
        const effectiveSignal = typeof sessionDirOrProgress === "function" ? pageOrSignal : signal;
        return listSessionCatalogPage({
            root: customSessionDir ?? getSessionsDir(),
            includeSubdirectories: customSessionDir === undefined,
            skipArchiveDirectories: true,
            readHeader: readSessionHeaderForDiscovery,
            buildInfo: buildSessionInfo,
            onProgress: progress,
            page,
            signal: effectiveSignal,
        });
    }
    static async listAll(sessionDirOrOnProgress, onProgressOrSignal, signal) {`,
    "paged-api",
  );
  return next;
}

function patchSessionManagerTypes(source) {
  unpatched(source, "export interface SessionListPageResult", "session-manager-types");
  let next = replaceOnce(
    source,
    `export type SessionListProgress = `,
    `export interface SessionListPageOptions {
    offset?: number;
    limit?: number;
    query?: string;
}
export interface SessionListPageResult {
    sessions: SessionInfo[];
    total: number;
    offset: number;
    hasMore: boolean;
}
export type SessionListProgress = `,
    "page-types",
  );
  next = replaceOnce(
    next,
    `    static list(cwd: string, sessionDir?: string, onProgress?: SessionListProgress, signal?: AbortSignal): Promise<SessionInfo[]>;
    /**
     * List all sessions across all project directories.`,
    `    static list(cwd: string, sessionDir?: string, onProgress?: SessionListProgress, signal?: AbortSignal): Promise<SessionInfo[]>;
    static listPage(cwd: string, sessionDir?: string, onProgress?: SessionListProgress, page?: SessionListPageOptions, signal?: AbortSignal): Promise<SessionListPageResult>;
    static listAllPage(onProgress?: SessionListProgress, page?: SessionListPageOptions, signal?: AbortSignal): Promise<SessionListPageResult>;
    static listAllPage(sessionDir?: string, onProgress?: SessionListProgress, page?: SessionListPageOptions, signal?: AbortSignal): Promise<SessionListPageResult>;
    /**
     * List all sessions across all project directories.`,
    "page-methods",
  );
  return next;
}

function patchSessionSelection(source) {
  // An engine-created conversation already has a durable journal before its first
  // user turn. Selecting its body must survive unload without inventing a user turn.
  let next = replaceOnce(source,
    `if (!model && hasExistingSession && sessionModel) {`,
    `if (!model && sessionModel) {`,
    "restore-empty-model");
  return replaceOnce(next,
    `if (thinkingLevel === undefined && hasExistingSession) {`,
    `if (thinkingLevel === undefined && (hasExistingSession || hasThinkingEntry)) {`,
    "restore-empty-thinking");
}

export const files = Object.freeze([
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/rubato-features/session-catalog/catalog.mjs",
    sourcePath: fileURLToPath(new URL("./catalog.mjs", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  patch("dist/core/session-manager.js", "df73493eb63a0309db2bb1a080c5e8ccd6ab1196db787de058bc9bf2c575cef8", patchSessionManagerRuntime),
  patch("dist/core/session-manager.d.ts", "fc74c73c4463f5351bb002e30e9d5be8f9c0787ea8ea007743f7b7380e2c2f01", patchSessionManagerTypes),
  patch("dist/core/sdk.js", "3a7c93000e0f84b4e6c8460dfdc3aab0f823bd6490cc1cf36183e5677feffb18", patchSessionSelection),
]);

export const feature = Object.freeze({ id: "session-catalog", patches, files });
