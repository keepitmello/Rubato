import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";
const PAGER_IMPORT = 'import { SessionPickerPager } from "../../../rubato-features/session-picker/pager.mjs";';

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[session-picker:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[session-picker:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) throw new Error(`[session-picker:${label}] expected pristine feature seam`);
}

function patch(path, preimageSha256, apply) {
  return Object.freeze({
    id: `session-picker:${path}`,
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path,
    preimageSha256,
    apply,
  });
}

function patchSelectorRuntime(source) {
  unpatched(source, PAGER_IMPORT, "selector-runtime");
  let next = replaceOnce(
    source,
    'import { filterAndSortSessions, hasSessionName } from "./session-selector-search.js";',
    `import { filterAndSortSessions, hasSessionName } from "./session-selector-search.js";\n${PAGER_IMPORT}`,
    "pager-import",
  );
  next = replaceOnce(
    next,
    `    onRenameSession;
    onError;
    maxVisible = 10;`,
    `    onRenameSession;
    onError;
    onNeedMore;
    maxVisible = 10;`,
    "list-more-callback",
  );
  next = replaceOnce(
    next,
    `        else if (kb.matches(keyData, "tui.select.down")) {
            this.selectedIndex = Math.min(this.filteredSessions.length - 1, this.selectedIndex + 1);
        }
        // Page up - jump up by maxVisible items
        else if (kb.matches(keyData, "tui.select.pageUp")) {
            this.selectedIndex = Math.max(0, this.selectedIndex - this.maxVisible);
        }
        // Page down - jump down by maxVisible items
        else if (kb.matches(keyData, "tui.select.pageDown")) {
            this.selectedIndex = Math.min(this.filteredSessions.length - 1, this.selectedIndex + this.maxVisible);
        }`,
    `        else if (kb.matches(keyData, "tui.select.down")) {
            this.selectedIndex = Math.min(this.filteredSessions.length - 1, this.selectedIndex + 1);
            this.maybeRequestMore();
        }
        // Page up - jump up by maxVisible items
        else if (kb.matches(keyData, "tui.select.pageUp")) {
            this.selectedIndex = Math.max(0, this.selectedIndex - this.maxVisible);
        }
        // Page down - jump down by maxVisible items
        else if (kb.matches(keyData, "tui.select.pageDown")) {
            this.selectedIndex = Math.min(this.filteredSessions.length - 1, this.selectedIndex + this.maxVisible);
            this.maybeRequestMore();
        }`,
    "navigation-load-more",
  );
  next = replaceOnce(
    next,
    `        this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filteredSessions.length - 1));
    }`,
    `        this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filteredSessions.length - 1));
        // Page arrival and scope changes both reapply the current filter.
        if (this.needsFullCatalog()) this.onNeedMore?.(true);
    }
    needsFullCatalog() {
        return this.nameFilter === "named" || this.searchInput.getValue().trim() !== "";
    }
    maybeRequestMore() {
        if (this.filteredSessions.length > 0 && this.selectedIndex >= this.filteredSessions.length - 3) {
            this.onNeedMore?.(false);
        }
    }`,
    "filtered-catalog",
  );
  next = replaceOnce(
    next,
    `    currentLoad = null;
    allLoad = null;`,
    `    currentLoad = null;
    allLoad = null;
    currentPaging = new SessionPickerPager();
    allPaging = new SessionPickerPager();`,
    "scope-pagers",
  );
  next = replaceOnce(
    next,
    `        // Start loading current sessions immediately
        void this.loadScope("current");`,
    `        this.sessionList.onNeedMore = (remaining) => {
            void this.loadMore(this.scope, remaining === true);
        };
        // Start loading current sessions immediately
        void this.loadScope("current");`,
    "bind-more-callback",
  );
  next = replaceOnce(
    next,
    `    enterRenameMode(sessionPath, currentName) {
        this.mode = "rename";`,
    `    disposePaging() {
        this.currentPaging.reset();
        this.allPaging.reset();
        this.cancelLoads();
    }
    pagingFor(scope) {
        return scope === "all" ? this.allPaging : this.currentPaging;
    }
    enterRenameMode(sessionPath, currentName) {
        this.mode = "rename";`,
    "paging-helpers",
  );
  next = replaceOnce(
    next,
    `        const isActive = () => (scope === "current" ? this.currentLoad : this.allLoad) === controller;`,
    `        const isActive = () => (scope === "current" ? this.currentLoad : this.allLoad) === controller;
        const pager = this.pagingFor(scope);
        pager.reset();`,
    "pager-reset",
  );
  next = replaceOnce(
    next,
    `            const sessions = await (scope === "current"
                ? this.currentSessionsLoader(onProgress, controller.signal)
                : this.allSessionsLoader(onProgress, controller.signal));`,
    `            const loadPage = async (loader) => {
                const request = pager.request();
                const result = await loader(onProgress, request, controller.signal);
                return pager.apply(result, [], { append: false, request });
            };
            const sessions = await (scope === "current"
                ? loadPage(this.currentSessionsLoader)
                : loadPage(this.allSessionsLoader));`,
    "paged-first-page",
  );
  next = replaceOnce(
    next,
    `            this.header.setLoading(false);
            this.sessionList.setSessions(sessions, showCwd);
            this.requestRender();`,
    `            this.header.setLoading(false);
            if (pager.hasMore) {
                this.header.setProgress(sessions.length, pager.total);
            }
            this.sessionList.setSessions(sessions, showCwd, pager.hasMore);
            this.requestRender();`,
    "paged-progress",
  );
  next = replaceOnce(
    next,
    `    toggleSortMode() {
        // Cycle: threaded -> recent -> relevance -> threaded`,
    `    async loadMore(scope, remaining) {
        const pager = this.pagingFor(scope);
        const generation = pager.beginMore();
        if (generation === undefined)
            return;
        if (scope === "current" ? this.currentLoad : this.allLoad) {
            pager.finishMore(generation);
            return;
        }
        const controller = new AbortController();
        if (scope === "current") {
            this.currentLoad = controller;
        }
        else {
            this.allLoad = controller;
        }
        const isActive = () => (scope === "current" ? this.currentLoad : this.allLoad) === controller;
        const loader = scope === "current" ? this.currentSessionsLoader : this.allSessionsLoader;
        if (scope === this.scope) {
            this.header.setLoading(true);
            this.requestRender();
        }
        const onProgress = (loaded, total) => {
            if (!isActive() || scope !== this.scope)
                return;
            this.header.setProgress(loaded, total);
            this.requestRender();
        };
        try {
            do {
                const request = pager.request({ remaining });
                const result = await loader(onProgress, request, controller.signal);
                if (!isActive())
                    return;
                const current = scope === "all" ? (this.allSessions ?? []) : (this.currentSessions ?? []);
                const sessions = pager.apply(result, current, { append: true, request });
                if (scope === "current") {
                    this.currentSessions = sessions;
                }
                else {
                    this.allSessions = sessions;
                }
                if (scope === this.scope) {
                    this.sessionList.setSessions(sessions, scope === "all", pager.hasMore);
                    this.header.setProgress(sessions.length, pager.total);
                    this.requestRender();
                }
                remaining = scope === this.scope && this.sessionList.needsFullCatalog();
            } while (remaining && pager.hasMore);
        }
        catch (err) {
            if (isActive() && scope === this.scope) {
                const message = err instanceof Error ? err.message : String(err);
                this.header.setStatusMessage({ type: "error", message: \`Failed to load sessions: \${message}\` }, 4000);
                this.requestRender();
            }
        }
        finally {
            if (isActive()) {
                if (scope === "current") {
                    this.currentLoad = null;
                }
                else {
                    this.allLoad = null;
                }
                if (scope === this.scope) {
                    this.header.setLoading(false);
                    this.requestRender();
                }
            }
            pager.finishMore(generation);
        }
    }
    toggleSortMode() {
        // Cycle: threaded -> recent -> relevance -> threaded`,
    "load-more",
  );
  return next;
}

function patchSelectorTypes(source) {
  let next = replaceOnce(
    source,
    `import type { SessionInfo, SessionListProgress } from "../../../core/session-manager.ts";`,
    `import type { SessionInfo, SessionListPageOptions, SessionListPageResult, SessionListProgress } from "../../../core/session-manager.ts";`,
    "selector-page-types",
  );
  next = replaceOnce(
    next,
    `    onRenameSession?: (sessionPath: string) => void;
    onError?: (message: string) => void;
    private maxVisible;`,
    `    onRenameSession?: (sessionPath: string) => void;
    onError?: (message: string) => void;
    onNeedMore?: (remaining: boolean) => void;
    private maxVisible;`,
    "list-more-type",
  );
  next = replaceOnce(
    next,
    `    private handleSearchInput;
}
type SessionsLoader = (onProgress?: SessionListProgress, signal?: AbortSignal) => Promise<SessionInfo[]>;`,
    `    private handleSearchInput;
    needsFullCatalog(): boolean;
    private maybeRequestMore;
}
type SessionsLoader = (onProgress?: SessionListProgress, page?: SessionListPageOptions, signal?: AbortSignal) => Promise<SessionInfo[] | SessionListPageResult>;`,
    "loader-type",
  );
  next = replaceOnce(
    next,
    `    private currentLoad;
    private allLoad;
    private mode;`,
    `    private currentLoad;
    private allLoad;
    private currentPaging;
    private allPaging;
    private mode;`,
    "pager-fields-type",
  );
  next = replaceOnce(
    next,
    `    private confirmRename;
    private loadScope;`,
    `    private confirmRename;
    disposePaging(): void;
    private pagingFor;
    private loadMore;
    private loadScope;`,
    "pager-methods-type",
  );
  return next;
}

function patchInteractiveRuntime(source) {
  let next = replaceOnce(
    source,
    `            const selector = new SessionSelectorComponent((onProgress, signal) => SessionManager.list(this.sessionManager.getCwd(), this.sessionManager.getCustomSessionDir(), onProgress, signal), (onProgress, signal) => SessionManager.listAll(this.sessionManager.getCustomSessionDir(), onProgress, signal), async (sessionPath) => {`,
    `            const selector = new SessionSelectorComponent((onProgress, page, signal) => page
                ? SessionManager.listPage(this.sessionManager.getCwd(), this.sessionManager.getCustomSessionDir(), onProgress, page, signal)
                : SessionManager.list(this.sessionManager.getCwd(), this.sessionManager.getCustomSessionDir(), onProgress, signal), (onProgress, page, signal) => page
                ? SessionManager.listAllPage(this.sessionManager.getCustomSessionDir(), onProgress, page, signal)
                : SessionManager.listAll(this.sessionManager.getCustomSessionDir(), onProgress, signal), async (sessionPath) => {`,
    "interactive-page-loaders",
  );
  next = replaceOnce(
    next,
    `            return { component: selector, focus: selector };
        });
    }
    async handleResumeSession(sessionPath, options) {`,
    `            return { component: selector, focus: selector, dispose: () => selector.disposePaging() };
        });
    }
    async handleResumeSession(sessionPath, options) {`,
    "interactive-dispose",
  );
  return next;
}

function patchMainRuntime(source) {
  return replaceOnce(
    source,
    `            const selectedPath = await selectSession((onProgress, signal) => SessionManager.list(cwd, sessionDir, onProgress, signal), (onProgress, signal) => SessionManager.listAll(sessionDir, onProgress, signal), settingsManager);`,
    `            const selectedPath = await selectSession((onProgress, page, signal) => page
                ? SessionManager.listPage(cwd, sessionDir, onProgress, page, signal)
                : SessionManager.list(cwd, sessionDir, onProgress, signal), (onProgress, page, signal) => page
                ? SessionManager.listAllPage(sessionDir, onProgress, page, signal)
                : SessionManager.listAll(sessionDir, onProgress, signal), settingsManager);`,
    "startup-page-loaders",
  );
}

function patchPickerTypes(source) {
  let next = replaceOnce(
    source,
    `import type { SessionInfo, SessionListProgress } from "../core/session-manager.ts";`,
    `import type { SessionInfo, SessionListPageOptions, SessionListPageResult, SessionListProgress } from "../core/session-manager.ts";`,
    "picker-page-types",
  );
  next = replaceOnce(
    next,
    `type SessionsLoader = (onProgress?: SessionListProgress, signal?: AbortSignal) => Promise<SessionInfo[]>;`,
    `type SessionsLoader = (onProgress?: SessionListProgress, page?: SessionListPageOptions, signal?: AbortSignal) => Promise<SessionInfo[] | SessionListPageResult>;`,
    "picker-loader-type",
  );
  return next;
}

function patchPickerRuntime(source) {
  return replaceOnce(
    source,
    `        const selector = new SessionSelectorComponent(currentSessionsLoader, allSessionsLoader, (path) => {
            if (!resolved) {
                resolved = true;
                void stopUi().then(() => resolve(path));
            }
        }, () => {
            if (!resolved) {
                resolved = true;
                void stopUi().then(() => resolve(null));
            }
        }, () => {
            void stopUi().then(() => process.exit(0));`,
    `        const finish = (value) => {
            if (resolved)
                return;
            resolved = true;
            selector.disposePaging();
            void stopUi().then(() => resolve(value));
        };
        const selector = new SessionSelectorComponent(currentSessionsLoader, allSessionsLoader, finish, () => finish(null), () => {
            selector.disposePaging();
            void stopUi().then(() => process.exit(0));`,
    "startup-finish",
  );
}

export const files = Object.freeze([
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/rubato-features/session-picker/pager.mjs",
    sourcePath: fileURLToPath(new URL("./pager.mjs", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  patch("dist/modes/interactive/components/session-selector.js", "d2f14f3100d11d6c10cdf38a0145cddca0ade3a21c3f03aa767b83ceefc45320", patchSelectorRuntime),
  patch("dist/modes/interactive/components/session-selector.d.ts", "84b54d7f425fb656354db8c9ad556f3337b773bd8ffd0bff91c0136031371d64", patchSelectorTypes),
  patch("dist/modes/interactive/interactive-mode.js", "68afc9835bcebaf433b56222ac8ee5f6405312140b4bf13576c56a0ba786607f", patchInteractiveRuntime),
  patch("dist/main.js", "4351b7e992e1b55f41c8bfcdb155d7436b3e12db9cad4d0f5e3f8d022f220c43", patchMainRuntime),
  patch("dist/cli/session-picker.js", "2c237743eaa44a51682b7bb31a9c943727c868cd2e191ae20f33d2fb10b22d05", patchPickerRuntime),
  patch("dist/cli/session-picker.d.ts", "ceb19ff55fbeea924167a77fb7cb373e03a265226b6abec580c4f7046a831734", patchPickerTypes),
]);

export const feature = Object.freeze({ id: "session-picker", patches, files });
