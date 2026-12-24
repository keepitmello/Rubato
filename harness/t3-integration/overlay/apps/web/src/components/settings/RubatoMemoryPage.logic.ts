// The memory page's decisions that do not need React: what "needs you", how a project's week reads,
// where a companion's line about the person sits next to the shared memory, and how questions filter.
import type {
  DreamTarget,
  MemoryFileEntry,
  MemoryInsights,
  MemoryOverlap,
  MemoryStoreSummary,
  ProjectChanges,
  UserMemoryView,
} from "../../state/rubatoMemory";
import type { SegnoAboutLine, SegnoMemoryView } from "../../state/rubatoSegnoMemory";

export type MemoryView = "home" | "me" | "projects" | "segno" | "dream" | "proposals";
export const MEMORY_VIEWS: readonly MemoryView[] = ["home", "me", "projects", "segno", "dream", "proposals"];

/**
 * What /memory keeps in its address, so a link or a reload lands on the same place:
 * /memory?view=projects&store=rubato&file=decisions/x.md. It goes through the router: the desktop app
 * keeps the route after "#", so writing window.location by hand dropped "#/memory" and landed home.
 */
export interface MemorySearch {
  readonly view?: MemoryView;
  readonly store?: string;
  readonly file?: string;
  readonly record?: string;
  readonly companion?: string;
  readonly settings?: "dream";
}

export interface MemoryAddress {
  readonly view: MemoryView;
  readonly project: { readonly store: string; readonly file?: string } | null;
  readonly segno: { readonly path: string; readonly companionId?: string; readonly settings?: "dream" } | null;
}

// The router parses search values as JSON, so a store named "2026" arrives as a number.
function searchText(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The route's validateSearch: the known keys, anything else dropped. */
export function memorySearch(raw: Record<string, unknown>): MemorySearch {
  const view = MEMORY_VIEWS.find((entry) => entry === raw.view);
  const store = searchText(raw.store);
  const file = searchText(raw.file);
  const record = searchText(raw.record);
  const companion = searchText(raw.companion);
  return {
    ...(view && view !== "home" ? { view } : {}),
    ...(store ? { store } : {}),
    ...(file ? { file } : {}),
    ...(record ? { record } : {}),
    ...(companion ? { companion } : {}),
    ...(raw.settings === "dream" ? { settings: "dream" } : {}),
  };
}

export function memoryAddress(search: MemorySearch): MemoryAddress {
  return {
    view: search.view ?? (search.store ? "projects" : search.companion || search.record ? "segno" : "me"),
    project: search.store ? { store: search.store, ...(search.file ? { file: search.file } : {}) } : null,
    segno: search.record || search.companion || search.settings ? { path: search.record ?? "", ...(search.settings ? { settings: search.settings } : {}), ...(search.companion ? { companionId: search.companion } : {}) } : null,
  };
}

/** Only the open view's target goes into the address. */
export function memorySearchFor(address: MemoryAddress): MemorySearch {
  const { view, project, segno } = address;
  return {
    ...(view !== "home" ? { view } : {}),
    ...(view === "projects" && project
      ? { store: project.store, ...(project.file ? { file: project.file } : {}) }
      : {}),
    ...(view === "segno" && segno?.settings ? { settings: segno.settings } : {}),
    ...(view === "segno" && segno?.path ? { record: segno.path } : {}),
    ...(view === "segno" && segno?.companionId ? { companion: segno.companionId } : {}),
  };
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();

/**
 * "12 hours ago" / "12시간 전" in `language`, read each time: the person can switch the interface
 * language while the page is open, and a formatter kept from before would stay in the old one.
 */
export function relativeTime(iso: string | null | undefined, language: string, now = Date.now()): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const locale = language === "ko" ? "ko" : "en";
  let format = relativeFormats.get(locale);
  if (!format) {
    format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    relativeFormats.set(locale, format);
  }
  const seconds = Math.round((then - now) / 1000);
  for (const [unit, size] of [["day", 86_400], ["hour", 3_600], ["minute", 60]] as const) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, "second");
}

/** The language the page asks the model to write in: the interface language. */
export function insightLanguage(uiLanguage: string | null): string {
  return uiLanguage === "ko" ? "Korean" : "English";
}

/** Stores that hold memory; an empty one is not memory and is not listed. */
export function listedStores<S extends Pick<MemoryStoreSummary, "empty" | "files">>(stores: readonly S[]): S[] {
  return stores.filter((store) => !(store.empty ?? store.files === 0));
}

/** A store can have multiple working roots. Only hide it if all its roots are companion homes. */
export function projectStores(stores: readonly MemoryStoreSummary[], homes: readonly string[]) {
  const canonical = (path: string) => {
    const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
    return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
  };
  const excluded = new Set(homes.filter(Boolean).map(canonical));
  return listedStores(stores).filter((store) => !store.home &&
    !(store.roots?.length && store.roots.every((root) => excluded.has(canonical(root)))));
}

export type NeedsYou =
  | { readonly kind: "improvements"; readonly id: string; readonly count: number }
  | { readonly kind: "question"; readonly id: string; readonly companionId: string; readonly text: string; readonly refs: string | null }
  | { readonly kind: "proposal"; readonly id: string; readonly companionId: string; readonly text: string; readonly refs: string | null }
  | { readonly kind: "overlap"; readonly id: string; readonly companionId: string; readonly overlap: MemoryOverlap; readonly line: string; readonly shared: string }
  | { readonly kind: "empty-stores"; readonly id: string; readonly stores: readonly string[] }
  | { readonly kind: "dream-failed"; readonly id: string; readonly store: string; readonly source: DreamTarget["kind"] | "project" };

/**
 * What the person should look at, most actionable first: the companion's open questions, overlaps
 * between what it knows and the shared memory, its prompt proposals, dreams that failed, and stores
 * that hold nothing. `dismissed` holds ids the person put away on this device.
 */
export function needsYou(input: {
  readonly segno: SegnoMemoryView | null;
  readonly overlaps: readonly MemoryOverlap[];
  readonly user: Pick<UserMemoryView, "topics"> | null;
  readonly stores: readonly MemoryStoreSummary[];
  readonly dismissed: ReadonlySet<string>;
  readonly targets: readonly DreamTarget[];
  readonly improvements: number;
}): NeedsYou[] {
  const items: NeedsYou[] = [];
  const { segno } = input;
  if (input.improvements > 0) items.push({ kind: "improvements", id: "improvements", count: input.improvements });
  if (segno?.questions) {
    for (const question of segno.questions.items) {
      if (question.sent) continue;
      items.push({ kind: question.proposal ? "proposal" : "question", id: question.id, companionId: segno.id, text: question.text, refs: question.refs });
    }
  }
  const lines = new Map((segno?.about ?? []).map((line) => [line.id, line]));
  const shared = new Map((input.user?.topics ?? []).flatMap((topic) => topic.items.map((item) => [item.path, item.text] as const)));
  for (const overlap of input.overlaps) {
    const line = lines.get(overlap.line);
    const sharedText = shared.get(overlap.shared);
    if (!line || sharedText === undefined || line.sent) continue;
    items.push({ kind: "overlap", id: `overlap:${overlap.line}:${overlap.shared}`, companionId: segno!.id, overlap, line: line.text, shared: sharedText });
  }
  for (const store of input.stores) {
    if (!store.lastRun || !failedStatus(store.lastRun.status)) continue;
    items.push({ kind: "dream-failed", id: `project:${store.store}:${store.lastRun.runId}`, store: store.store, source: "project" });
  }
  for (const target of input.targets) {
    if (!upkeepFailed(target)) continue;
    items.push({ kind: "dream-failed", id: `${target.kind}:${target.companionId ?? ""}`, store: target.title, source: target.kind });
  }
  const empty = input.stores.filter((store) => store.empty).map((store) => store.store).sort();
  if (empty.length > 0) items.push({ kind: "empty-stores", id: `empty:${empty.join(",")}`, stores: empty });
  const rank: Record<NeedsYou["kind"], number> = { improvements: 0, question: 1, overlap: 2, proposal: 3, "dream-failed": 4, "empty-stores": 5 };
  return items
    .filter((item) => !input.dismissed.has(item.id))
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank[a.item.kind] - rank[b.item.kind] || a.index - b.index)
    .map(({ item }) => item);
}

/**
 * The "needs you" card folded: the first `max` items with at most `perKind` of one kind, so a long
 * list of questions does not hide the overlaps and failures behind it. Order is kept.
 */
export function foldNeeds<T extends { readonly kind: string }>(items: readonly T[], max = 5, perKind = 2): T[] {
  const taken = new Map<string, number>();
  const shown: T[] = [];
  for (let round = 0; round < perKind && shown.length < max; round++) {
    for (const item of items) {
      if (shown.length >= max) break;
      if ((taken.get(item.kind) ?? 0) !== round || shown.includes(item)) continue;
      taken.set(item.kind, round + 1);
      shown.push(item);
    }
  }
  // Fewer kinds than room: fill up with the rest, still in order.
  for (const item of items) {
    if (shown.length >= max) break;
    if (!shown.includes(item)) shown.push(item);
  }
  return items.filter((item) => shown.includes(item));
}

export interface ChangeCounts {
  readonly added: number;
  readonly modified: number;
  readonly deleted: number;
}

/** A project's week as counts per kind of answer: decisions, references, everything else. */
export function changeCounts(project: Pick<ProjectChanges, "files">): {
  readonly decision: ChangeCounts;
  readonly reference: ChangeCounts;
  readonly other: ChangeCounts;
} {
  const zero = () => ({ added: 0, modified: 0, deleted: 0 });
  const counts = { decision: zero(), reference: zero(), other: zero() };
  for (const file of project.files) {
    const bucket = file.kind === "decision" ? counts.decision : file.kind === "reference" ? counts.reference : counts.other;
    if (file.change === "added") bucket.added += 1;
    else if (file.change === "deleted") bucket.deleted += 1;
    else bucket.modified += 1;
  }
  return counts;
}

/**
 * The parts of a project's headline, as interface phrases with their number: "{0} decisions changed",
 * "{0} new" and so on. Zero counts are left out.
 */
export function changePhrases(project: Pick<ProjectChanges, "files">): Array<{ readonly phrase: string; readonly n: number }> {
  const counts = changeCounts(project);
  const phrases: Array<{ phrase: string; n: number }> = [];
  const add = (phrase: string, n: number) => {
    if (n > 0) phrases.push({ phrase, n });
  };
  add("{0} decisions changed", counts.decision.modified);
  add("{0} new decisions", counts.decision.added);
  add("{0} facts changed", counts.reference.modified);
  add("{0} new facts", counts.reference.added);
  add("{0} notes changed", counts.other.modified + counts.other.added);
  add("{0} removed", counts.decision.deleted + counts.reference.deleted + counts.other.deleted);
  return phrases;
}

/** The second line when no summary in the person's language is ready yet: the questions themselves. */
export function fallbackTopics(project: Pick<ProjectChanges, "files">, limit = 3): { readonly titles: readonly string[]; readonly more: number } {
  const titles = project.files
    .filter((file) => file.change !== "deleted")
    .map((file) => file.title ?? file.path.replace(/^.*\//, "").replace(/\.md$/, "").replaceAll("-", " "));
  return { titles: titles.slice(0, limit), more: Math.max(0, titles.length - limit) };
}

/** The summary line for a project when the cached one was written for this very week. */
export function projectLine(insights: Pick<MemoryInsights, "projects"> | null, store: string): string | null {
  const lines = insights?.projects.value?.lines;
  if (!lines || insights?.projects.stale) return null;
  return lines[store] ?? null;
}

export interface PlacedLines {
  /** Companion lines that sit right after a shared line, by the shared record's path. */
  readonly besideShared: ReadonlyMap<string, ReadonlyArray<{ readonly line: SegnoAboutLine; readonly overlap: MemoryOverlap }>>;
  /** Companion lines with no shared counterpart. */
  readonly alone: readonly SegnoAboutLine[];
}

/** Where each of a companion's lines about the person shows on the Me view. */
export function placeCompanionLines(lines: readonly SegnoAboutLine[], overlaps: readonly MemoryOverlap[], sharedPaths: ReadonlySet<string>): PlacedLines {
  const besideShared = new Map<string, Array<{ line: SegnoAboutLine; overlap: MemoryOverlap }>>();
  const placed = new Set<string>();
  for (const overlap of overlaps) {
    const line = lines.find((entry) => entry.id === overlap.line);
    if (!line || !sharedPaths.has(overlap.shared) || placed.has(line.id)) continue;
    placed.add(line.id);
    besideShared.set(overlap.shared, [...(besideShared.get(overlap.shared) ?? []), { line, overlap }]);
  }
  return { besideShared, alone: lines.filter((line) => !placed.has(line.id)) };
}

export type QuestionFilter = "all" | "decision" | "reference" | "recent";
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** A store's files as questions: filtered by kind or by recent change and by the search words, newest change first. */
export function filterQuestions(files: readonly MemoryFileEntry[], filter: QuestionFilter, query: string, now = Date.now()): MemoryFileEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return files
    .filter((file) => {
      if (filter === "decision" && file.kind !== "decision") return false;
      if (filter === "reference" && file.kind !== "reference") return false;
      if (filter === "recent" && !(file.changedAt && now - Date.parse(file.changedAt) < RECENT_MS)) return false;
      const haystack = `${file.path} ${file.title ?? ""} ${file.description ?? ""}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .toSorted((a, b) => String(b.changedAt ?? "").localeCompare(String(a.changedAt ?? "")) || a.path.localeCompare(b.path));
}

/** A file's question as a person reads it: its heading, else its description, else its name. */
export function questionTitle(file: Pick<MemoryFileEntry, "path" | "title" | "description">): string {
  if (file.title) return file.title;
  if (file.description) return file.description;
  return file.path.replace(/^.*\//, "").replace(/\.md$/, "").replaceAll("-", " ");
}

/** Counts for the Me tile: shared lines per topic and the companion's own. */
export function meCounts(user: Pick<UserMemoryView, "topics" | "count"> | null, segno: Pick<SegnoMemoryView, "about"> | null) {
  return {
    shared: user?.count ?? 0,
    topics: (user?.topics ?? []).map((topic) => ({ id: topic.id, title: topic.title, n: topic.items.length })),
    companion: (segno?.about ?? []).filter((line) => line.kind === "user").length,
  };
}

/** The open items on a companion's status board: every line of its first section. */
export function openItems(segno: Pick<SegnoMemoryView, "status"> | null): number {
  return segno?.status?.sections[0]?.items.length ?? 0;
}

/** The oldest date a list of `refs` notes mentions, as MM-DD, for "oldest from 10-20". */
export function oldestRef(items: ReadonlyArray<{ readonly refs: string | null }>): string | null {
  const dates = items.flatMap((item) => [...(item.refs ?? "").matchAll(/\b(\d{2})-(\d{2})\b/g)].map((match) => `${match[1]}-${match[2]}`));
  return dates.length === 0 ? null : dates.toSorted()[0]!;
}

/** The overview's week card: answers changed in the window, by kind, and who saved them. */
export function weekTotals(projects: ReadonlyArray<Pick<ProjectChanges, "files" | "writers">>): {
  readonly files: number;
  readonly projects: number;
  readonly kinds: { readonly decision: number; readonly reference: number; readonly other: number };
  readonly writers: { readonly dream: number; readonly session: number; readonly you: number };
} {
  const kinds = { decision: 0, reference: 0, other: 0 };
  const writers = { dream: 0, session: 0, you: 0 };
  for (const project of projects) {
    for (const file of project.files) kinds[file.kind === "decision" ? "decision" : file.kind === "reference" ? "reference" : "other"] += 1;
    writers.dream += project.writers.dream;
    writers.session += project.writers.session;
    writers.you += project.writers.you;
  }
  return { files: kinds.decision + kinds.reference + kinds.other, projects: projects.filter((project) => project.files.length > 0).length, kinds, writers };
}

function failedStatus(status: string | null | undefined): boolean {
  return status === "failed" || status === "crashed" || status === "error";
}

function upkeepFailed(target: DreamTarget): boolean {
  // The service also sets error for "busy" and "not-due"; neither is a failure.
  return failedStatus(target.lastStatus) || (!target.lastStatus && Boolean(target.error));
}

/** Project runs live in stores; the center owns the shared, companion and document runs. */
export function dreamGlance(stores: ReadonlyArray<Pick<MemoryStoreSummary, "store" | "enabled" | "lastRun" | "running" | "empty" | "files">>, targets: readonly DreamTarget[]): {
  readonly lastAt: string | null;
  readonly failed: readonly string[];
  readonly running: readonly string[];
  readonly on: number;
} {
  let lastAt: string | null = null;
  for (const store of stores) {
    const at = store.lastRun?.finishedAt ?? store.lastRun?.startedAt ?? null;
    if (at && (!lastAt || Date.parse(at) > Date.parse(lastAt))) lastAt = at;
  }
  for (const target of targets) {
    if (target.lastAt && (!lastAt || Date.parse(target.lastAt) > Date.parse(lastAt))) lastAt = target.lastAt;
  }
  return {
    lastAt,
    failed: [...stores.filter((store) => failedStatus(store.lastRun?.status)).map((store) => store.store), ...targets.filter(upkeepFailed).map((target) => target.title)],
    running: [...stores.filter((store) => store.running !== null).map((store) => store.store), ...targets.filter((target) => target.running).map((target) => target.title)],
    on: listedStores(stores).filter((store) => store.enabled).length + targets.filter((target) => target.enabled).length,
  };
}

export function isMemoryTopic(path: string): boolean {
  return /(?:^|\/)areas\/[^/]+\.md$/.test(path);
}

/** A companion record's name as a person reads it: the day, the week, or the file's own name. */
export function recordName(path: string): { readonly kind: "daily" | "diary" | "weekly" | "entity" | "other"; readonly label: string } {
  const file = path.replace(/^.*\//, "").replace(/\.md$/, "");
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(file);
  if (day && path.includes("/diary/")) return { kind: "diary", label: `${day[2]}-${day[3]}` };
  if (day) return { kind: "daily", label: `${day[2]}-${day[3]}` };
  const week = /^\d{4}-(W\d{2})$/.exec(file);
  if (week) return { kind: "weekly", label: week[1]! };
  if (path.includes("/entities/")) return { kind: "entity", label: file };
  return { kind: "other", label: file };
}

export type InlinePiece = { readonly kind: "text" | "strong" | "code"; readonly text: string };

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)\s]*\)/g;

/**
 * A companion's or a model's one-line note as a person reads it: **bold** and `code` become
 * pieces the row styles, a [link](target) keeps its words. Anything else stays as written.
 */
export function inlineMarkdown(text: string): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  let last = 0;
  const push = (kind: InlinePiece["kind"], value: string) => {
    if (value === "") return;
    const previous = pieces.at(-1);
    if (kind === "text" && previous?.kind === "text") pieces[pieces.length - 1] = { kind, text: previous.text + value };
    else pieces.push({ kind, text: value });
  };
  for (const match of text.matchAll(INLINE)) {
    push("text", text.slice(last, match.index));
    if (match[1] !== undefined) push("strong", match[1]);
    else if (match[2] !== undefined) push("code", match[2]);
    else push("text", match[3] ?? "");
    last = match.index + match[0].length;
  }
  push("text", text.slice(last));
  return pieces;
}

/**
 * A note that opens with a bold label ("**Repo split done (12-07):** the rest") reads as a row:
 * the label is the title, the rest its summary. Notes without one keep a single line.
 */
export function leadAndRest(text: string): { readonly lead: string | null; readonly rest: string } {
  const match = /^\s*\*\*(.+?)\*\*\s*:?\s*([\s\S]*)$/.exec(text);
  if (!match || match[2]!.trim() === "") return { lead: null, rest: text };
  return { lead: match[1]!.replace(/\s*:\s*$/, ""), rest: match[2]!.trim() };
}
