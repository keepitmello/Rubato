import type {
  MemoryFileDetail,
  MemoryFileEntry,
  MemoryFileKind,
  MemoryLang,
  MemoryListItem,
  MemoryScope,
  MemorySearchHit,
  MemoryStoreSummary,
  MemoryWriter,
  ParsedFrontmatter,
  UserMemoryView,
  UserMemoryViewItem,
  UserMemoryViewTopic,
} from "./memoryTypes";

export const USER_STORE = "user.shared";

const KIND_SET: ReadonlySet<string> = new Set(["decision", "reference", "skill", "other"]);
const WRITER_SET: ReadonlySet<string> = new Set(["dream", "session", "you"]);

export const COPY = {
  title: "Memory",
  refresh: "Refresh",
  edit: "Edit",
  save: "Save",
  saving: "Saving…",
  cancel: "Cancel",
  delete: "Delete",
  deleting: "Deleting…",
  retry: "Retry",
  reloadLatest: "Reload latest",
  discard: "Discard",
  keepEditing: "Keep editing",
  loading: "Loading memories…",
  loadingDetail: "Loading memory…",
  searching: "Searching…",
  searchFailed: "Could not search memory contents. Only local matches are shown.",
  loadFailed: "Could not load memories",
  listIncomplete: "Could not load all memories. Refresh to try again.",
  permissionDeniedTitle: "Permission required",
  permissionDeniedDetail: "This connection does not have permission to view or edit memories.",
  notConfiguredTitle: "Memory unavailable",
  notConfiguredDetail: "Rubato memory is not configured on this Mac.",
  noComputerTitle: "No computer connected",
  noComputerDetail: "Connect a paired Mac to browse and edit saved memories.",
  emptyTitle: "No memories yet",
  emptyDetail: "Memories saved from conversations and projects will appear here.",
  searchEmptyTitle: "No matching memories",
  searchEmptyDetail: "Try a different search term or scope.",
  searchPlaceholder: "Search memories…",
  clearSearch: "Clear search",
  scopes: {
    all: "All",
    user: "About me",
    project: "Projects",
  } satisfies Record<MemoryScope, string>,
  aboutMe: "About me",
  projectFallback: "Project",
  kinds: {
    decision: "Decision",
    reference: "Reference",
    skill: "Skill",
    other: "",
  } satisfies Record<MemoryFileKind, string>,
  summaryLabel: "Summary",
  contentLabel: "Content",
  notePlaceholder: "Short note for this change (optional)",
  editBodyOnly: "Body",
  editRaw: "Full markdown",
  truncatedNotice: "This memory is large and only the first part is shown. Edit it on your Mac to avoid truncating it.",
  readOnlyNotice: "This shared memory is read-only on this Mac.",
  conflictNotice: "This memory changed on another device. Reload the latest version before saving.",
  saveFailed: "Could not save memory",
  deleteFailed: "Could not delete memory",
  deleteConfirmTitle: "Delete this memory?",
  deleteConfirmBody: "This removes the saved memory from this Mac.",
  discardTitle: "Discard unsaved changes?",
  discardBody: "Your edits have not been saved yet.",
  emptyContent: "No content.",
};

type WidenCopy<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => R
    : T extends Record<string, unknown>
      ? { readonly [K in keyof T]: WidenCopy<T[K]> }
      : T;

export type MemoryCopy = WidenCopy<typeof COPY>;

export const COPY_KO: MemoryCopy = {
  title: "메모리",
  refresh: "새로고침",
  edit: "수정하기",
  save: "저장하기",
  saving: "저장 중…",
  cancel: "취소하기",
  delete: "삭제하기",
  deleting: "삭제 중…",
  retry: "다시 시도하기",
  reloadLatest: "최신 내용 불러오기",
  discard: "버리기",
  keepEditing: "계속 수정하기",
  loading: "메모리를 불러오는 중…",
  loadingDetail: "내용을 불러오는 중…",
  searching: "검색 중…",
  searchFailed: "메모리 본문을 검색하지 못했습니다. 불러온 목록에서 찾은 결과만 표시합니다.",
  loadFailed: "메모리를 불러올 수 없습니다",
  listIncomplete: "메모리 목록을 전부 불러오지 못했습니다. 새로고침해 주세요.",
  permissionDeniedTitle: "권한이 필요합니다",
  permissionDeniedDetail: "이 연결에는 메모리를 보거나 수정할 권한이 없습니다.",
  notConfiguredTitle: "메모리를 사용할 수 없습니다",
  notConfiguredDetail: "이 Mac에 Rubato 메모리가 설정되어 있지 않습니다.",
  noComputerTitle: "연결된 컴퓨터가 없습니다",
  noComputerDetail: "저장된 메모리를 보려면 페어링된 Mac을 연결하세요.",
  emptyTitle: "저장된 메모리가 없습니다",
  emptyDetail: "대화와 프로젝트에서 쌓인 메모리가 이곳에 표시됩니다.",
  searchEmptyTitle: "검색 결과가 없습니다",
  searchEmptyDetail: "다른 검색어나 범위를 선택해 보세요.",
  searchPlaceholder: "메모리 검색…",
  clearSearch: "검색어 지우기",
  scopes: {
    all: "전체",
    user: "내 정보",
    project: "프로젝트",
  },
  aboutMe: "내 정보",
  projectFallback: "프로젝트",
  kinds: {
    decision: "결정",
    reference: "참고",
    skill: "스킬",
    other: "",
  },
  summaryLabel: "요약",
  contentLabel: "내용",
  notePlaceholder: "변경 메모 (선택)",
  editBodyOnly: "본문",
  editRaw: "전체 Markdown",
  truncatedNotice: "내용이 커서 앞부분만 표시됩니다. 잘리지 않도록 Mac에서 수정하세요.",
  readOnlyNotice: "이 공유 메모리는 현재 Mac에서 읽기 전용입니다.",
  conflictNotice: "다른 기기에서 이 메모리가 변경되었습니다. 최신 내용을 다시 불러온 뒤 저장하세요.",
  saveFailed: "메모리를 저장할 수 없습니다",
  deleteFailed: "메모리를 삭제할 수 없습니다",
  deleteConfirmTitle: "이 메모리를 삭제할까요?",
  deleteConfirmBody: "저장된 메모리가 이 Mac에서 삭제됩니다.",
  discardTitle: "변경 사항을 버릴까요?",
  discardBody: "수정 중인 내용이 아직 저장되지 않았습니다.",
  emptyContent: "내용이 없습니다.",
};

export function copyFor(lang: MemoryLang): MemoryCopy {
  return lang === "ko" ? COPY_KO : COPY;
}

export function memoryItemKey(store: string, filePath: string): string {
  return `${store}::${filePath}`;
}

export function scopeOfStore(store: string): "user" | "project" {
  return store === USER_STORE ? "user" : "project";
}

export function kindFromPath(filePath: string): MemoryFileKind {
  if (filePath.startsWith("decisions/")) return "decision";
  if (filePath.startsWith("reference/")) return "reference";
  if (filePath.startsWith("skills/")) return "skill";
  return "other";
}

export function humanizeFileName(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  const base = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  const withoutExt = base.replace(/\.md$/i, "");
  const words = withoutExt.replace(/[-_]+/g, " ").trim();
  if (!words) return base || filePath;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function folderBasename(dirPath: string): string {
  const trimmed = dirPath.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function humanizeStoreName(store: string, fallback: string): string {
  const clean = store.replace(/^shared\./, "").replace(/--[0-9a-f]{6,}$/i, "");
  const words = clean.replace(/[-_.]+/g, " ").trim();
  if (!words) return fallback;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function friendlyStoreLabel(
  store: Pick<MemoryStoreSummary, "store" | "roots" | "home">,
  projectTitlesByRoot: ReadonlyMap<string, string>,
  lang: MemoryLang = "en",
): string {
  const copy = copyFor(lang);
  if (store.store === USER_STORE) return copy.aboutMe;
  if (store.roots && store.roots.length > 0) {
    for (const root of store.roots) {
      const matched = projectTitlesByRoot.get(root);
      if (matched) return matched;
    }
    return folderBasename(store.roots[0]!);
  }
  return humanizeStoreName(store.store, copy.projectFallback);
}

export function parseFrontmatter(raw: string): ParsedFrontmatter {
  // Consume whole metadata lines up to the first standalone closing delimiter.
  const match = /^---\r?\n((?:[^\n]*\n)*?)---(?:\r?\n|$)/.exec(raw);
  if (!match) {
    return { rawFrontmatter: null, description: null, body: raw };
  }
  const rawFrontmatter = match[0];
  const body = raw.slice(rawFrontmatter.length);
  const inner = match[1]!;
  let description: string | null = null;
  for (const line of inner.split(/\r?\n/)) {
    const field = /^description\s*:\s*(.*)$/.exec(line);
    if (!field) continue;
    const value = field[1]!.trim().replace(/^(['"])(.*)\1$/, "$2");
    if (value && value !== ">" && value !== "|") description = value;
    break;
  }
  return { rawFrontmatter, description, body };
}

export function reassembleFrontmatter(rawFrontmatter: string | null, body: string): string {
  if (!rawFrontmatter) return body;
  if (!body || rawFrontmatter.endsWith("\n")) return rawFrontmatter + body;
  const newline = rawFrontmatter.endsWith("\r\n---") ? "\r\n" : "\n";
  return rawFrontmatter + newline + body;
}

/** Changing the editor view must not change the Markdown that will be saved. */
export function memoryEditorDraft(content: string, rawMode = false) {
  if (rawMode) return { rawMode, text: content, frontmatter: null };
  const parsed = parseFrontmatter(content);
  return { rawMode, text: parsed.body, frontmatter: parsed.rawFrontmatter };
}

export function memoryEditorContent(draft: ReturnType<typeof memoryEditorDraft>): string {
  return draft.rawMode ? draft.text : reassembleFrontmatter(draft.frontmatter, draft.text);
}

function compareUpdatedDesc(a: MemoryListItem, b: MemoryListItem): number {
  const aTime = a.updatedAt ? Date.parse(a.updatedAt) : 0;
  const bTime = b.updatedAt ? Date.parse(b.updatedAt) : 0;
  if (aTime !== bTime) return bTime - aTime;
  return a.title.localeCompare(b.title);
}

export function buildMemoryItems(options: {
  readonly userFiles: readonly MemoryFileEntry[];
  readonly userViewFallback?: UserMemoryView | null;
  readonly stores: readonly MemoryStoreSummary[];
  readonly projectFilesByStore: ReadonlyMap<string, readonly MemoryFileEntry[]>;
  readonly projectTitlesByRoot: ReadonlyMap<string, string>;
  readonly lang: MemoryLang;
}): readonly MemoryListItem[] {
  const copy = copyFor(options.lang);
  const items: MemoryListItem[] = [];

  if (options.userFiles.length > 0) {
    for (const file of options.userFiles) {
      if (!file.path.endsWith(".md")) continue;
      items.push({
        key: memoryItemKey(USER_STORE, file.path),
        store: USER_STORE,
        path: file.path,
        scope: "user",
        title: file.title?.trim() || humanizeFileName(file.path),
        summary: file.description,
        sourceLabel: copy.aboutMe,
        kind: file.kind,
        updatedAt: file.changedAt,
        ...(file.revision ? { revision: file.revision } : {}),
      });
    }
  } else if (options.userViewFallback) {
    for (const topic of options.userViewFallback.topics) {
      for (const entry of topic.items) {
        const lines = entry.conclusion.filter((line) => line !== entry.text);
        const content = [entry.text, ...lines].join("\n\n");
        items.push({
          key: memoryItemKey(USER_STORE, entry.path),
          store: USER_STORE,
          path: entry.path,
          scope: "user",
          title: entry.text,
          summary: topic.title ?? null,
          sourceLabel: copy.aboutMe,
          kind: "other",
          updatedAt: entry.updatedAt ?? options.userViewFallback.updatedAt,
          readOnly: true,
          preloadedContent: content,
        });
      }
    }
  }

  for (const store of options.stores) {
    if (store.empty || store.store === USER_STORE) continue;
    const files = options.projectFilesByStore.get(store.store) ?? [];
    const label = friendlyStoreLabel(store, options.projectTitlesByRoot, options.lang);
    for (const file of files) {
      if (!file.path.endsWith(".md")) continue;
      items.push({
        key: memoryItemKey(store.store, file.path),
        store: store.store,
        path: file.path,
        scope: "project",
        title: file.title?.trim() || humanizeFileName(file.path),
        summary: file.description,
        sourceLabel: label,
        kind: file.kind,
        updatedAt: file.changedAt ?? store.lastChangeAt,
        ...(file.revision ? { revision: file.revision } : {}),
      });
    }
  }

  return items.sort(compareUpdatedDesc);
}

export function filterMemoryItems(
  items: readonly MemoryListItem[],
  scope: MemoryScope,
  query: string,
): readonly MemoryListItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    if (scope !== "all" && item.scope !== scope) return false;
    if (!needle) return true;
    return (
      item.title.toLowerCase().includes(needle) ||
      (item.summary?.toLowerCase().includes(needle) ?? false) ||
      item.sourceLabel.toLowerCase().includes(needle)
    );
  });
}

export function mergeSearchHits(options: {
  readonly hits: readonly MemorySearchHit[];
  readonly itemsByKey: ReadonlyMap<string, MemoryListItem>;
  readonly storeLabels: ReadonlyMap<string, string>;
  readonly scope: MemoryScope;
  readonly lang: MemoryLang;
  readonly excludedKeys?: ReadonlySet<string>;
}): readonly MemoryListItem[] {
  const copy = copyFor(options.lang);
  const seen = new Set<string>();
  const results: MemoryListItem[] = [];

  for (const hit of options.hits) {
    const scope = scopeOfStore(hit.store);
    if (options.scope !== "all" && scope !== options.scope) continue;
    const key = memoryItemKey(hit.store, hit.path);
    if (seen.has(key) || options.excludedKeys?.has(key)) continue;
    seen.add(key);
    const existing = options.itemsByKey.get(key);
    if (existing) {
      results.push({
        ...existing,
        summary: existing.summary || hit.preview || hit.description,
      });
      continue;
    }
    results.push({
      key,
      store: hit.store,
      path: hit.path,
      scope,
      title: humanizeFileName(hit.path),
      summary: hit.description || hit.preview || null,
      sourceLabel:
        scope === "user"
          ? copy.aboutMe
          : (options.storeLabels.get(hit.store) ?? humanizeStoreName(hit.store, copy.projectFallback)),
      kind: kindFromPath(hit.path),
      updatedAt: null,
    });
  }

  return results;
}

export function removeMemoryItem(
  items: readonly MemoryListItem[],
  key: string,
): readonly MemoryListItem[] {
  return items.filter((item) => item.key !== key);
}

export interface MemorySearchState {
  readonly generation: number;
  readonly hits: readonly MemorySearchHit[] | null;
  readonly searching: boolean;
  readonly deletedKeys: readonly string[];
}

export function initialMemorySearchState(): MemorySearchState {
  return { generation: 0, hits: null, searching: false, deletedKeys: [] };
}

/** Starts a new search request generation, invalidating any earlier in-flight response. */
export function startMemorySearch(state: MemorySearchState): MemorySearchState {
  return { ...state, generation: state.generation + 1, searching: true };
}

/** Applies a search response only if its generation matches the active generation. */
export function resolveMemorySearch(
  state: MemorySearchState,
  generation: number,
  hits: readonly MemorySearchHit[] | null,
): MemorySearchState {
  if (generation !== state.generation) return state;
  return { ...state, hits, searching: false };
}

/** Clears stale hits and bumps generation after a Save/Delete/Refresh mutation. */
export function invalidateMemorySearch(
  state: MemorySearchState,
  deletedKey?: string,
): MemorySearchState {
  const deletedKeys =
    deletedKey && !state.deletedKeys.includes(deletedKey)
      ? [...state.deletedKeys, deletedKey]
      : state.deletedKeys;
  return {
    generation: state.generation + 1,
    hits: null,
    searching: false,
    deletedKeys,
  };
}

/**
 * Runs a single search against the latest generation tracker, ignoring stale responses
 * that settle after an invalidation (e.g. a delete or edit while search was pending).
 */
export async function executeTrackedMemorySearch(options: {
  readonly query: string;
  readonly search: (query: string, signal?: AbortSignal) => Promise<{ readonly results: readonly MemorySearchHit[] }>;
  readonly getGeneration: () => number;
  readonly generation: number;
  readonly signal?: AbortSignal;
  readonly onResults: (hits: readonly MemorySearchHit[] | null) => void;
  readonly onSettled: () => void;
}): Promise<boolean> {
  try {
    const response = await options.search(options.query, options.signal);
    if (options.generation !== options.getGeneration()) return false;
    options.onResults(response.results);
    options.onSettled();
    return true;
  } catch {
    if (options.generation !== options.getGeneration()) return false;
    options.onResults(null);
    options.onSettled();
    return false;
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatMemoryDate(iso: string | null, nowMs: number, lang: MemoryLang = "en"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffMs = Math.max(0, nowMs - ms);
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return lang === "ko" ? "방금" : "Just now";
  if (minutes < 60) return lang === "ko" ? `${minutes}분 전` : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return lang === "ko" ? `${hours}시간 전` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return lang === "ko" ? `${days}일 전` : `${days}d ago`;
  const date = new Date(ms);
  if (lang === "ko") return `${date.getMonth() + 1}월 ${date.getDate()}일`;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// --- Defensive API response parsing ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function parseStoresResponse(raw: unknown): { readonly stores: readonly MemoryStoreSummary[] } {
  if (!isRecord(raw)) throw new Error("Invalid memory stores response.");
  const stores: MemoryStoreSummary[] = [];
  if (Array.isArray(raw.stores)) {
    for (const entry of raw.stores) {
      if (!isRecord(entry) || typeof entry.store !== "string") continue;
      stores.push({
        store: entry.store,
        ...(entry.shared === true ? { shared: true } : {}),
        roots: Array.isArray(entry.roots)
          ? entry.roots.filter((r): r is string => typeof r === "string")
          : null,
        home: typeof entry.home === "boolean" ? entry.home : null,
        files: typeof entry.files === "number" && Number.isFinite(entry.files) ? entry.files : 0,
        empty: Boolean(entry.empty),
        lastChangeAt: strOrNull(entry.lastChangeAt),
        enabled: entry.enabled !== false,
      });
    }
  }
  return { stores };
}

export function parseFilesResponse(raw: unknown): {
  readonly store: string;
  readonly files: readonly MemoryFileEntry[];
  readonly truncated: boolean;
} {
  if (!isRecord(raw) || typeof raw.store !== "string") throw new Error("Invalid memory files response.");
  const files: MemoryFileEntry[] = [];
  if (Array.isArray(raw.files)) {
    for (const entry of raw.files) {
      if (!isRecord(entry) || typeof entry.path !== "string") continue;
      const kind =
        typeof entry.kind === "string" && KIND_SET.has(entry.kind)
          ? (entry.kind as MemoryFileKind)
          : kindFromPath(entry.path);
      const writer =
        typeof entry.writer === "string" && WRITER_SET.has(entry.writer)
          ? (entry.writer as MemoryWriter)
          : null;
      files.push({
        path: entry.path,
        ...(typeof entry.revision === "string" ? { revision: entry.revision } : {}),
        description: strOrNull(entry.description),
        title: strOrNull(entry.title),
        kind,
        changedAt: strOrNull(entry.changedAt),
        writer,
      });
    }
  }
  return { store: raw.store, files, truncated: Boolean(raw.truncated) };
}

export function parseFileDetailResponse(raw: unknown): MemoryFileDetail {
  if (!isRecord(raw) || typeof raw.store !== "string" || typeof raw.path !== "string" || typeof raw.content !== "string") {
    throw new Error("Invalid memory file response.");
  }
  return {
    store: raw.store,
    path: raw.path,
    content: raw.content,
    truncated: Boolean(raw.truncated),
    ...(typeof raw.revision === "string" ? { revision: raw.revision } : {}),
  };
}

export function parseSearchResponse(raw: unknown): {
  readonly engine: "msearch" | "plain";
  readonly results: readonly MemorySearchHit[];
} {
  if (!isRecord(raw)) throw new Error("Invalid memory search response.");
  const results: MemorySearchHit[] = [];
  if (Array.isArray(raw.results)) {
    for (const hit of raw.results) {
      if (!isRecord(hit) || typeof hit.store !== "string" || typeof hit.path !== "string") continue;
      results.push({
        store: hit.store,
        path: hit.path,
        description: strOrNull(hit.description),
        preview: typeof hit.preview === "string" ? hit.preview : "",
      });
    }
  }
  return {
    engine: raw.engine === "msearch" ? "msearch" : "plain",
    results,
  };
}

export function parseUserViewResponse(raw: unknown): UserMemoryView {
  if (!isRecord(raw)) throw new Error("Invalid user memory view response.");
  const topics: UserMemoryViewTopic[] = [];
  if (Array.isArray(raw.topics)) {
    for (const topic of raw.topics) {
      if (!isRecord(topic) || typeof topic.id !== "string") continue;
      const items: UserMemoryViewItem[] = [];
      if (Array.isArray(topic.items)) {
        for (const item of topic.items) {
          if (!isRecord(item) || typeof item.path !== "string" || typeof item.text !== "string") continue;
          items.push({
            path: item.path,
            text: item.text,
            conclusion: Array.isArray(item.conclusion)
              ? item.conclusion.filter((l): l is string => typeof l === "string")
              : [],
            updatedAt: strOrNull(item.updatedAt),
          });
        }
      }
      topics.push({
        id: topic.id,
        title: strOrNull(topic.title),
        items,
      });
    }
  }
  return {
    exists: Boolean(raw.exists),
    updatedAt: strOrNull(raw.updatedAt),
    topics,
    count: typeof raw.count === "number" && Number.isFinite(raw.count) ? raw.count : 0,
  };
}
