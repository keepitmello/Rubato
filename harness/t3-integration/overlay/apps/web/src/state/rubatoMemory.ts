import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { rubatoHttpAccess } from "./rubatoHttp";
import { readPreparedConnection } from "./session";

/** The route Rubato adds to the T3 server on this Mac for Settings > Memory. */
const MEMORY_ROUTE = "/rubato/memory";

export interface MemoryStoreStatus {
  readonly store: string;
  readonly enabled: boolean;
  readonly lastDreamAt?: string;
  readonly lastRunId?: string;
  readonly newSessions: number;
  readonly due: boolean;
  readonly roots?: readonly string[];
  readonly home?: boolean;
  readonly files?: number;
  readonly running: { readonly startedAt?: string; readonly source: "gui" | "other" } | null;
  readonly lastGuiRun: {
    readonly startedAt?: string;
    readonly status: string;
    readonly runId?: string;
    readonly reason?: string;
  } | null;
}

/** One store as its directory shows it; fast, no session scan. */
export interface MemoryStoreSummary {
  readonly store: string;
  readonly shared?: boolean;
  /** The store's git working tree on this Mac. */
  readonly repo: string;
  /** Project folders the store belongs to; null when the store predates store.json. */
  readonly roots: readonly string[] | null;
  readonly home: boolean | null;
  readonly files: number;
  /** Opened by an agent but never written to: not memory, so the page does not list it. */
  readonly empty: boolean;
  readonly lastChangeAt: string | null;
  /** The newest dream that ran to an end (not skipped, not a trial). */
  readonly lastRun: {
    readonly runId: string;
    readonly status: string;
    readonly startedAt?: string;
    readonly finishedAt?: string;
    readonly reason?: string;
    readonly attempts: ReadonlyArray<DreamAttempt>;
    readonly landed: boolean;
    /** Sessions it read. */
    readonly sessions?: number;
    readonly model?: string;
    /** Files it changed in the store (0 when it did not land). */
    readonly changed?: number;
  } | null;
  readonly enabled: boolean;
  readonly running: { readonly startedAt?: string; readonly source: "gui" | "other" } | null;
}

export type MemoryFileKind = "decision" | "reference" | "skill" | "other";
export type MemoryWriter = "dream" | "session" | "you";

/** One file of a store: one question's current answer. */
export interface MemoryFileEntry {
  readonly path: string;
  readonly revision?: string;
  readonly description: string | null;
  /** Its `# ` heading: the question it answers. */
  readonly title?: string | null;
  readonly kind?: MemoryFileKind;
  readonly changedAt?: string | null;
  readonly writer?: MemoryWriter | null;
}

/** One commit in a question's history. */
export interface MemoryFileCommit {
  readonly sha: string;
  readonly at: string;
  readonly writer: MemoryWriter;
  readonly change: DreamChangeKind;
  readonly path: string;
  readonly from?: string;
  /** The commit's reason; null when a session's edit was taken in without one. */
  readonly text: string | null;
  readonly adopted: boolean;
  readonly runId?: string;
}

/** One project's changes over the last days, for the one-line summary. */
export interface ProjectChanges {
  readonly store: string;
  readonly key: string;
  readonly at: string;
  readonly writers: Readonly<Record<MemoryWriter, number>>;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly change: DreamChangeKind;
    readonly kind: MemoryFileKind;
    readonly title: string | null;
  }>;
  readonly reasons: readonly string[];
}

/** A cached model answer: ready, being written (with the last one, `stale`), failed, or not started. */
export interface InsightState<T> {
  readonly status: "ready" | "working" | "failed" | "idle";
  readonly value: T | null;
  readonly stale?: boolean;
  readonly error?: string;
  readonly at?: string;
  readonly model?: string | null;
}

/** A companion's line about the person that says the same as, adds to, or contradicts a shared one. */
export interface MemoryOverlap {
  /** The companion line's id (rubatoSegnoMemory SegnoAboutLine.id). */
  readonly line: string;
  /** The shared record's path. */
  readonly shared: string;
  readonly relation: "same" | "overlap" | "conflict";
  readonly note: string;
}

export interface MemoryInsights {
  readonly language: string;
  readonly overlaps: Readonly<Record<string, InsightState<{ readonly pairs: readonly MemoryOverlap[] }>>>;
  readonly projects: InsightState<{ readonly lines: Readonly<Record<string, string>> }>;
  readonly changes: { readonly since: string; readonly days: number; readonly projects: readonly ProjectChanges[] };
}

export type DreamReasoning = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type MemorySearchRoute = "gateway" | "codex" | "openai";

export interface MemorySearchConfig {
  readonly route: MemorySearchRoute;
  readonly effectiveRoute: MemorySearchRoute | "none";
  readonly rerank: boolean;
  readonly hasCodexLogin: boolean;
  readonly hasOpenaiKey: boolean;
  readonly openaiKeyHint: string | null;
  readonly gatewayUrl: string | null;
}

/** One rung of the dream's model ladder; the dream tries them in order. */
export interface DreamModel {
  readonly model: string;
  /** null: the model's own default. */
  readonly reasoning: DreamReasoning | null;
}

export interface MemoryStatus {
  readonly models: readonly DreamModel[];
  readonly customModels?: boolean;
  readonly skillTriageModels?: readonly DreamModel[] | null;
  readonly skillDraftModels?: readonly DreamModel[] | null;
  readonly stores: readonly MemoryStoreStatus[];
}

export interface DreamRunSummary {
  readonly runId: string;
  readonly status: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly model?: string;
  readonly reason?: string;
  readonly review?: "merged" | "rejected" | "reverted";
  readonly reviewedAt?: string;
  readonly sessions: number;
  readonly commits: number;
  /** Every model tried, in ladder order; a failed one carries its last output line. */
  readonly attempts: ReadonlyArray<DreamAttempt>;
  /** In the store now: merged and not reverted since. */
  readonly landed: boolean;
}

export interface DreamAttempt {
  readonly model: string;
  readonly ok: boolean;
  readonly error?: string;
}

/** One commit on a store's main line, read for the overview: who wrote it and what it touched. */
export interface MemoryActivity {
  readonly store: string;
  readonly sha: string;
  readonly at: string;
  /** dream: a dream's merge; you: an edit from this page; session: an agent's write. */
  readonly kind: "dream" | "session" | "you";
  /** The commit's reason (a dream's report summary); null when a session saved without one. */
  readonly text: string | null;
  readonly runId?: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly change: DreamChangeKind }>;
}

export interface MemorySearchHit {
  readonly store: string;
  readonly path: string;
  readonly description: string | null;
  readonly preview: string;
}

export type DreamChangeKind = "added" | "modified" | "deleted" | "renamed";

/** One file a dream changed, with what its report says about it. */
export interface DreamChange {
  readonly path: string;
  readonly change: DreamChangeKind;
  /** The old path of a renamed file. */
  readonly from?: string;
  /** The file's front-matter description (for a deleted file, as it was). */
  readonly description: string | null;
  readonly added: number;
  readonly removed: number;
  /** Report lines naming this file: why it changed, a claim fixed against code, a resolved conflict. */
  readonly notes: ReadonlyArray<{ readonly kind: "why" | "code" | "conflict"; readonly text: string }>;
  /** This file's part of the diff. */
  readonly diff: string;
}

export interface DreamRunDetail extends DreamRunSummary {
  readonly store: string;
  readonly report: string | null;
  /** The report's 요약. */
  readonly summary: string | null;
  readonly changes: readonly DreamChange[];
  readonly diffNote: string | null;
  /** Where an agent asked about the run reads it. */
  readonly sources: {
    readonly report: string | null;
    readonly range: { readonly base: string; readonly head: string } | null;
  };
}

/** The explicit personality setting (soul.md): added to every conversation. */
export interface SelfFiles {
  readonly soul: string;
  readonly repo: boolean;
}

/** The shared store that holds what Rubato remembers about the user (memory-core USER_STORE_ID). */
export const USER_STORE = "user.shared";

export interface UserMemoryEvidence {
  readonly raw: string;
  readonly date?: string;
  readonly where?: string;
  /** The user's own words, verbatim. */
  readonly quote?: string;
}

export interface UserMemoryItem {
  readonly rule?: { readonly description: string | null; readonly blob: string; readonly state: "on" | "off" | "changed" } | null;
  readonly path: string;
  /** The line the user reads: the summary in their language, else the record's own conclusion. */
  readonly text: string;
  readonly summarized: boolean;
  readonly conclusion: readonly string[];
  readonly scope: readonly string[];
  readonly evidence: readonly UserMemoryEvidence[];
  readonly updatedAt: string | null;
}

export interface UserMemoryTopic {
  readonly id: string;
  readonly title: string | null;
  readonly items: readonly UserMemoryItem[];
}

export interface UserMemoryChange {
  readonly path: string;
  readonly topic: string;
  readonly change: "added" | "modified" | "deleted" | "renamed";
  readonly from?: string;
  readonly before?: string;
  readonly after?: string;
}

export interface UserMemoryAskResult {
  readonly status: "done" | "failed" | "busy";
  /** The model's answer, in the user's language. */
  readonly reply?: string;
  /** What actually changed in the store, read back after it landed. */
  readonly changes: readonly UserMemoryChange[];
  readonly forgotten: ReadonlyArray<{ readonly what: string }>;
  readonly model?: string;
  readonly finishedAt: string;
  readonly reason?: string;
  /** The change landed, but something after it did not finish. */
  readonly problems?: ReadonlyArray<"forget-unrecorded" | "summary-stale" | "changes-unread" | "reply-lost">;
}

export interface UserMemoryAsk {
  readonly id: string;
  readonly text: string;
  readonly focus: { readonly path: string; readonly text?: string } | null;
  readonly createdAt: string;
  readonly state: "working" | "done" | "failed" | "busy";
  readonly result: UserMemoryAskResult | null;
}

export interface UserMemoryView {
  readonly exists: boolean;
  readonly revision: string | null;
  readonly updatedAt: string | null;
  readonly language: string | null;
  readonly topics: readonly UserMemoryTopic[];
  readonly count: number;
  readonly dream: {
    readonly running: boolean;
    readonly lastAt: string | null;
    readonly lastStatus: string | null;
    readonly waiting: number;
  };
  readonly legacyProfile: "none" | "waiting" | "carried";
  readonly asks: readonly UserMemoryAsk[];
}

export interface SkillProposalEvidence {
  readonly kind: "verifier_pass" | "intent_verified" | "repeated_success";
  readonly sessionId: string;
  readonly timestamp: string;
  readonly teamRunId?: string;
  readonly verdict?: string;
  readonly excerpt: string;
}

export interface SkillProposalDiffLine {
  readonly kind: "context" | "add" | "remove" | "hunk";
  readonly text: string;
}

interface ProposalHeader {
  readonly id: string;
  readonly revision: number;
  readonly state: "ready_for_user" | "in_progress" | "approved" | "rejected";
  readonly kind: "skill" | "structural";
  readonly operation: "create" | "update" | "note";
  readonly publication: { readonly revision?: number };
  readonly store: string;
  readonly skillName: string;
  readonly targetScope: "user" | "bundled-source";
  readonly title: string;
  readonly summary: string;
  readonly createdAt: string;
}

interface ProposalRecord extends ProposalHeader {
  readonly version: 2;
  readonly origin: {
    readonly environment: string;
    readonly workspacePath?: string;
    readonly companionId?: string;
    readonly store?: string;
    readonly projectId?: string;
  };
  readonly target: { readonly checkSpec: string };
  readonly brief: { readonly action: string; readonly problem: string; readonly effect: string; readonly scope: string; readonly locale: string };
  readonly details: { readonly draft: string; readonly change: string; readonly guarantees: string };
  readonly review: { readonly summary?: string; readonly recommendation?: string };
  readonly action: { readonly sessionId?: string; readonly requestId?: string; readonly result?: string };
  readonly decision: { readonly kind?: string; readonly reason?: string; readonly agySync?: "pending" | "synced" | "failed" };
  readonly behaviorChange: string;
  readonly preservedGuarantees: string;
  readonly draftContent: string;
  readonly evidence: readonly SkillProposalEvidence[];
}

/** List/show include a live comparison; mutation receipts do not. */
export interface SkillProposal extends ProposalRecord {
  readonly targetPath: string | null;
  readonly conflict: boolean;
  readonly diffLines: readonly SkillProposalDiffLine[];
}

export interface SkillProposalList {
  readonly isAuthor: boolean;
  readonly pendingCount: number;
  readonly reviewDelayed: boolean;
  readonly proposals: readonly SkillProposal[];
}

export interface SkillProposalSummary {
  readonly isAuthor: boolean;
  readonly pendingCount: number;
  readonly reviewDelayed: boolean;
  readonly newest: ProposalHeader | null;
  readonly pendingIds: readonly string[];
}

const skillProposalListeners = new Set<() => void>();

export function subscribeSkillProposalsChanged(listener: () => void): () => void {
  skillProposalListeners.add(listener);
  return () => { skillProposalListeners.delete(listener); };
}

export function notifySkillProposalsChanged(): void {
  for (const listener of skillProposalListeners) {
    try { listener(); } catch { /* isolate listeners */ }
  }
}

export class MemoryRequestError extends Schema.TaggedError<MemoryRequestError>()(
  "MemoryRequestError",
  { code: Schema.String, message: Schema.String },
) {}

function requestError(code: string, message: string) {
  return new MemoryRequestError({ code, message });
}

async function call<T>(
  environmentId: EnvironmentId | null,
  action: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const prepared = environmentId === null ? null : readPreparedConnection(environmentId);
  if (!prepared) throw requestError("unavailable", "This Mac is not connected.");
  const access = await rubatoHttpAccess(prepared);
  if (!access)
    throw requestError("unavailable", "Memory settings are not available on this connection.");
  const response = await fetch(`${access.baseUrl}${MEMORY_ROUTE}/${action}`, {
    method: "POST",
    credentials: access.credentials,
    headers: { ...access.headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch((cause: unknown) => {
    throw requestError(
      "network",
      cause instanceof Error ? `Could not reach this Mac: ${cause.message}` : "Could not reach this Mac.",
    );
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: undefined })
    | { error?: { code?: string; message?: string } }
    | null;
  if (!response.ok || payload === null || (payload as { error?: unknown }).error) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    if (response.status === 401)
      throw requestError("unauthorized", "This connection is not allowed to change memory settings.");
    throw requestError(
      error?.code ?? `http-${response.status}`,
      error?.message ?? `Request failed (HTTP ${response.status}).`,
    );
  }
  return payload as T;
}

export interface MePage {
  path: string;
  title: string;
  description: string;
  text: string;
  revision: string;
}

export type MeCompanion = { id: string; title: string; pages: MePage[] };
type PageAddress = Pick<MePage, "path" | "revision"> & { companionId: string };
export interface DreamTarget {
  kind: "user" | "companion" | "docs";
  companionId?: string;
  title: string;
  enabled: boolean;
  running: boolean;
  lastAt: string | null;
  lastStatus: string | null;
  error: string | null;
  models?: Array<{ model: string; thinking?: string }>;
  customModels?: boolean;
}
export interface DreamCenter {
  selfImprovementEnabled: boolean;
  selfImprovementDisabledByEnv: boolean;
  targets: DreamTarget[];
}

export const rubatoMemory = {
  mePages: (env: EnvironmentId | null) => call<{ companions: MeCompanion[] }>(env, "me-pages"),
  meEdit: (env: EnvironmentId | null, body: PageAddress & { text: string | null }) =>
    call<{ ok: true }>(env, "me-edit", body),
  meShare: (env: EnvironmentId | null, body: PageAddress & { selection: string; confirmed: true; sharedPath?: string }) =>
    call<{ ok: true }>(env, "me-share", body),
  dreamCenter: (env: EnvironmentId | null) => call<DreamCenter>(env, "dream-center"),
  dreamNow: (env: EnvironmentId | null, target: Pick<DreamTarget, "kind" | "companionId">) =>
    call<{ ok: true }>(env, "dream-now", target),
  stores: (env: EnvironmentId | null) =>
    call<{ memoryRoot: string; stores: MemoryStoreSummary[] }>(env, "stores"),
  files: (env: EnvironmentId | null, store: string) =>
    call<{ store: string; files: MemoryFileEntry[]; truncated: boolean }>(env, "files", { store }),
  file: (env: EnvironmentId | null, store: string, path: string) =>
    call<{ store: string; path: string; content: string; truncated: boolean; revision?: string }>(env, "file", {
      store,
      path,
    }),
  /** Writes the whole file and commits it; the commit is null when nothing changed. */
  saveFile: (env: EnvironmentId | null, store: string, path: string, content: string, message?: string, revision?: string) =>
    call<{ store: string; path: string; content: string; commit: string | null; revision?: string }>(env, "save-file", {
      store,
      path,
      content,
      revision,
      ...(message ? { message } : {}),
    }),
  deleteFile: (env: EnvironmentId | null, store: string, path: string, revision?: string) =>
    call<{ store: string; path: string; commit: string | null }>(env, "delete-file", {
      store,
      path,
      revision,
    }),
  deleteStore: (env: EnvironmentId | null, store: string) =>
    call<{ store: string; archive: string }>(env, "delete-store", { store, confirm: store }),
  status: (env: EnvironmentId | null) => call<MemoryStatus>(env, "status"),
  activity: (env: EnvironmentId | null, limit: number) =>
    call<{ items: MemoryActivity[] }>(env, "activity", { limit }),
  /** Every commit that changed one file, newest first. */
  fileHistory: (env: EnvironmentId | null, store: string, path: string) =>
    call<{ store: string; path: string; commits: MemoryFileCommit[] }>(env, "file-history", { store, path }),
  fileDiff: (env: EnvironmentId | null, store: string, path: string, sha: string) =>
    call<{ store: string; path: string; sha: string; diff: string; truncated: boolean }>(env, "file-diff", { store, path, sha }),
  /**
   * This week per project, the overlaps between the shared user memory and each companion's lines,
   * and one plain line per project in `language`. A missing answer starts one model call in the
   * background (`start: false` only reads); poll while a status is "working".
   */
  insights: (env: EnvironmentId | null, language: string, start = true) =>
    call<MemoryInsights>(env, "insights", { language, start }),
  search: (env: EnvironmentId | null, query: string) =>
    call<{ engine: "msearch" | "plain"; results: MemorySearchHit[] }>(env, "search", { query }),
  runs: (env: EnvironmentId | null, store: string) =>
    call<{ store: string; runs: DreamRunSummary[] }>(env, "runs", {
      store,
    }),
  run: (env: EnvironmentId | null, store: string, runId: string) =>
    call<DreamRunDetail>(env, "run", { store, runId }),
  dream: (env: EnvironmentId | null, store: string) =>
    call<{ store: string; startedAt: string }>(env, "dream", { store }),
  config: (
    env: EnvironmentId | null,
    change:
      | { models: ReadonlyArray<{ model: string; reasoning?: DreamReasoning }> }
      | { skillTriageModels: ReadonlyArray<{ model: string; reasoning?: DreamReasoning }> | null }
      | { skillDraftModels: ReadonlyArray<{ model: string; reasoning?: DreamReasoning }> | null }
      | { store: string; enabled: boolean }
      | { selfImprovementEnabled: boolean }
      /** null puts titles back on the built-in ladder. */
      | { titleModels: ReadonlyArray<{ model: string; reasoning?: DreamReasoning }> | null }
      /** The language small models write titles and summaries in; null follows each session's own. */
      | { language: string | null }
      | { searchRoute?: MemorySearchRoute; searchRerank?: boolean; searchOpenaiApiKey?: string | null },
  ) => call<{ saved: unknown[] }>(env, "config", change),
  searchConfig: (env: EnvironmentId | null) => call<MemorySearchConfig>(env, "search-config"),
  /** The ladder session titles and the Stats card run on; `custom` is false while it is the built-in one. */
  titleModels: (env: EnvironmentId | null) =>
    call<{ models: DreamModel[]; custom: boolean; language: string | null }>(env, "title-models"),
  self: (env: EnvironmentId | null) => call<SelfFiles>(env, "self"),
  saveSoul: (env: EnvironmentId | null, content: string, summary?: string) =>
    call<{ file: string; commit: string | null }>(env, "self-save", {
      file: "soul.md",
      content,
      ...(summary ? { summary } : {}),
    }),
  /** What Rubato remembers about the user, with the requests made about it and how they ended. */
  userView: (env: EnvironmentId | null) => call<UserMemoryView>(env, "user-view"),
  userRule: (env: EnvironmentId | null, path: string, blob: string, load: boolean) =>
    call<{ saved: boolean }>(env, "user-rule", { path, blob, load }),
  /** Records the forget of a landed request whose ledger write failed (problems: forget-unrecorded). */
  userReforget: (env: EnvironmentId | null, id: string) => call<UserMemoryAskResult>(env, "user-reforget", { id }),
  /** Hands a request to a model; follow it through userView until it is no longer working. */
  userAsk: (
    env: EnvironmentId | null,
    text: string,
    focus: { readonly path: string; readonly text?: string } | null,
  ) => call<{ id: string; createdAt: string }>(env, "user-ask", { text, ...(focus ? { focus } : {}) }),
  skillProposals: (env: EnvironmentId | null, status: "all" | "pending" | SkillProposal["state"] = "all") =>
    call<SkillProposalList>(env, "skill-proposals", { status }),
  skillProposalsSummary: (env: EnvironmentId | null) =>
    call<SkillProposalSummary>(env, "skill-proposals-summary"),
  showSkillProposal: (env: EnvironmentId, id: string) =>
    call<SkillProposal>(env, "skill-proposal-show", { id }),
  approveSkillProposal: (env: EnvironmentId, id: string, revision: number, requestId: string) =>
    call<{ proposal: ProposalRecord }>(env, "skill-proposal-approve", { id, revision, requestId }),
  dispatchSkillProposal: (env: EnvironmentId, id: string, revision: number, requestId: string) =>
    call<{ proposal: ProposalRecord }>(env, "skill-proposal-dispatch", { id, revision, requestId }),
  markSkillProposalFixed: (env: EnvironmentId, id: string, revision: number) =>
    call<{ proposal: ProposalRecord }>(env, "skill-proposal-mark-fixed", { id, revision }),
  rejectSkillProposal: (env: EnvironmentId, id: string, revision: number, reason?: string) =>
    call<{ proposal: ProposalRecord }>(env, "skill-proposal-reject", { id, revision, ...(reason ? { reason } : {}) }),
};
