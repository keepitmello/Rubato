export type MemoryLang = "en" | "ko";
export type MemoryScope = "all" | "user" | "project";
export type MemoryFileKind = "decision" | "reference" | "skill" | "other";
export type MemoryWriter = "dream" | "session" | "you";

export interface MemoryStoreSummary {
  readonly store: string;
  readonly shared?: boolean;
  readonly roots: readonly string[] | null;
  readonly home: boolean | null;
  readonly files: number;
  readonly empty: boolean;
  readonly lastChangeAt: string | null;
  readonly enabled: boolean;
}

export interface MemoryFileEntry {
  readonly path: string;
  readonly revision?: string;
  readonly description: string | null;
  readonly title: string | null;
  readonly kind: MemoryFileKind;
  readonly changedAt: string | null;
  readonly writer: MemoryWriter | null;
}

export interface MemoryFileDetail {
  readonly store: string;
  readonly path: string;
  readonly content: string;
  readonly truncated: boolean;
  readonly revision?: string;
}

export interface MemorySaveResult {
  readonly store: string;
  readonly path: string;
  readonly content: string;
  readonly commit: string | null;
  readonly revision?: string;
}

export interface MemoryDeleteResult {
  readonly store: string;
  readonly path: string;
  readonly commit: string | null;
}

export interface MemorySearchHit {
  readonly store: string;
  readonly path: string;
  readonly description: string | null;
  readonly preview: string;
}

export interface UserMemoryViewItem {
  readonly path: string;
  readonly text: string;
  readonly conclusion: readonly string[];
  readonly updatedAt: string | null;
}

export interface UserMemoryViewTopic {
  readonly id: string;
  readonly title: string | null;
  readonly items: readonly UserMemoryViewItem[];
}

export interface UserMemoryView {
  readonly exists: boolean;
  readonly updatedAt: string | null;
  readonly topics: readonly UserMemoryViewTopic[];
  readonly count: number;
}

export interface MemoryListItem {
  readonly key: string;
  readonly store: string;
  readonly path: string;
  readonly scope: "user" | "project";
  readonly title: string;
  readonly summary: string | null;
  readonly sourceLabel: string;
  readonly kind: MemoryFileKind;
  readonly updatedAt: string | null;
  readonly revision?: string;
  readonly readOnly?: boolean;
  readonly preloadedContent?: string;
}

export interface ParsedFrontmatter {
  readonly rawFrontmatter: string | null;
  readonly description: string | null;
  readonly body: string;
}
