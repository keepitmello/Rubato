import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const httpMocks = vi.hoisted(() => ({
  awaitPrepared: vi.fn(),
  rubatoFetch: vi.fn(),
}));

vi.mock("../companions/rubatoHttp", () => ({
  RubatoRequestError: class RubatoRequestError extends Error {
    readonly _tag = "RubatoRequestError";
    readonly code: string;
    readonly status: number;
    constructor(args: { code: string; message: string; status: number }) {
      super(args.message);
      this.code = args.code;
      this.status = args.status;
    }
  },
  isRubatoRequestError: (error: unknown) =>
    error instanceof Error && (error as { _tag?: string })._tag === "RubatoRequestError",
  awaitPrepared: httpMocks.awaitPrepared,
  rubatoFetch: httpMocks.rubatoFetch,
}));

import { callMemoryAction, memoryApi, MEMORY_ROUTE } from "./memoryApi";
import {
  buildMemoryItems,
  executeTrackedMemorySearch,
  filterMemoryItems,
  formatMemoryDate,
  friendlyStoreLabel,
  humanizeFileName,
  initialMemorySearchState,
  invalidateMemorySearch,
  kindFromPath,
  memoryItemKey,
  mergeSearchHits,
  parseFileDetailResponse,
  parseFilesResponse,
  parseFrontmatter,
  parseSearchResponse,
  parseStoresResponse,
  parseUserViewResponse,
  reassembleFrontmatter,
  memoryEditorDraft,
  memoryEditorContent,
  removeMemoryItem,
  resolveMemorySearch,
  startMemorySearch,
  USER_STORE,
} from "./memoryLogic";

describe("rubato-memory frontmatter & naming", () => {
  it("keeps edited metadata when returning from Full markdown to Body and saving", () => {
    const original = "---\r\ndescription: old\r\n---\r\n\r\nFirst line\r\n";
    const initial = memoryEditorDraft(original);
    const full = memoryEditorDraft(memoryEditorContent(initial), true);
    expect(full.text).toBe(original);
    const changed = full.text.replace("old", "updated");
    const body = memoryEditorDraft(memoryEditorContent({ ...full, text: changed }));
    expect(memoryEditorContent(body)).toBe(changed);
    expect(memoryEditorContent({ ...body, text: body.text + "Next" })).toBe(changed + "Next");
  });

  it.each(["---not a closing line\nBody", "----\nBody", "---\r", "---\rBody"])(
    "does not split or rewrite a draft ending in %j",
    (suffix) => {
      const content = `---\ntitle: T\n${suffix}`;
      expect(parseFrontmatter(content)).toEqual({
        rawFrontmatter: null,
        description: null,
        body: content,
      });
      const body = memoryEditorDraft(content);
      const full = memoryEditorDraft(memoryEditorContent(body), true);
      expect(full.text).toBe(content);
      expect(memoryEditorContent(memoryEditorDraft(memoryEditorContent(full)))).toBe(content);
    },
  );

  it.each(["\n", "\r\n"])("ends empty frontmatter before a body horizontal rule (%j)", (newline) => {
    const header = `---${newline}---`;
    const body = `Body${newline}${newline}---${newline}${newline}After`;
    const content = header + newline + body;
    expect(parseFrontmatter(header)).toEqual({ rawFrontmatter: header, description: null, body: "" });
    expect(parseFrontmatter(content)).toEqual({ rawFrontmatter: header + newline, description: null, body });
    expect(memoryEditorContent(memoryEditorDraft(content))).toBe(content);
  });

  it("saves the exact Raw edit after invalidating the closing delimiter and returning to Body", () => {
    const original = "---\ndescription: old\n---\n\nBody";
    const full = memoryEditorDraft(memoryEditorContent(memoryEditorDraft(original)), true);
    const changed = full.text.replace("\n---\n", "\n---not closed\n");
    const body = memoryEditorDraft(memoryEditorContent({ ...full, text: changed }));
    expect(body.text).toBe(changed);
    expect(memoryEditorContent(body)).toBe(changed);
  });

  it.each(["\n", "\r\n"])("preserves the frontmatter's line ending when adding a body (%j)", (newline) => {
    const header = `---${newline}title: T${newline}---`;
    const draft = memoryEditorDraft(header);
    expect(memoryEditorContent(draft)).toBe(header);
    expect(memoryEditorContent({ ...draft, text: "Body" })).toBe(header + newline + "Body");
    expect(memoryEditorContent({ ...draft, text: newline + "Body" })).toBe(header + newline + newline + "Body");

    const terminated = memoryEditorDraft(header + newline);
    expect(memoryEditorContent(terminated)).toBe(header + newline);
    expect(memoryEditorContent({ ...terminated, text: newline + "Body" })).toBe(header + newline + newline + "Body");
  });

  it("parses and reassembles frontmatter without losing metadata", () => {
    const raw = `---\ndescription: "Prefers concise replies"\n---\n\n# Reply style\n\nKeep answers short.\n`;
    const parsed = parseFrontmatter(raw);
    expect(parsed.description).toBe("Prefers concise replies");
    expect(parsed.body).toContain("# Reply style");
    const updated = reassembleFrontmatter(parsed.rawFrontmatter, "\n# Reply style\n\nBe direct.\n");
    expect(updated).toContain('description: "Prefers concise replies"');
    expect(updated).toContain("Be direct.");
    expect(reassembleFrontmatter(null, "Plain body")).toBe("Plain body");
  });

  it("humanizes file names and hides internal store names", () => {
    expect(humanizeFileName("decisions/mobile-settings-layout.md")).toBe("Mobile settings layout");
    expect(kindFromPath("decisions/a.md")).toBe("decision");
    expect(kindFromPath("reference/a.md")).toBe("reference");
    expect(kindFromPath("skills/a.md")).toBe("skill");
    expect(kindFromPath("notes/a.md")).toBe("other");

    const titles = new Map([["/Users/wy/repos/rubato-lab", "Rubato Lab"]]);
    expect(friendlyStoreLabel({ store: USER_STORE, roots: null, home: null }, titles, "en")).toBe("About me");
    expect(
      friendlyStoreLabel({ store: "rubato-lab--deadbeef", roots: ["/Users/wy/repos/rubato-lab"], home: false }, titles, "en"),
    ).toBe("Rubato Lab");
    expect(
      friendlyStoreLabel({ store: "my-app--abcdef12", roots: null, home: false }, new Map(), "en"),
    ).toBe("My app");
  });

  it("formats memory dates cleanly", () => {
    const now = Date.parse("2026-12-26T12:00:00Z");
    expect(formatMemoryDate("2026-12-26T11:59:50Z", now, "en")).toBe("Just now");
    expect(formatMemoryDate("2026-12-26T10:00:00Z", now, "ko")).toBe("2시간 전");
    expect(formatMemoryDate("2026-12-23T12:00:00Z", now, "en")).toBe("3d ago");
  });
});

describe("rubato-memory list building, filtering, and search", () => {
  const items = buildMemoryItems({
    userFiles: [
      {
        path: "preferences/tone.md",
        title: "Preferred tone",
        description: "Casual Korean replies",
        kind: "other",
        changedAt: "2026-12-26T01:00:00Z",
        writer: "dream",
      },
    ],
    stores: [
      {
        store: "rubato-lab--123456",
        roots: ["/Users/wy/repos/rubato-lab"],
        home: false,
        files: 1,
        empty: false,
        lastChangeAt: "2026-12-25T00:00:00Z",
        enabled: true,
      },
      {
        store: "empty-store",
        roots: [],
        home: false,
        files: 0,
        empty: true,
        lastChangeAt: null,
        enabled: true,
      },
    ],
    projectFilesByStore: new Map([
      [
        "rubato-lab--123456",
        [
          {
            path: "decisions/settings-layout.md",
            title: "Settings layout",
            description: "Mirror desktop 4-group layout",
            kind: "decision",
            changedAt: "2026-12-25T10:00:00Z",
            writer: "session",
          },
        ],
      ],
    ]),
    projectTitlesByRoot: new Map([["/Users/wy/repos/rubato-lab", "Rubato Lab"]]),
    lang: "en",
  });

  it("combines user and non-empty project memories sorted newest first", () => {
    expect(items).toHaveLength(2);
    expect(items[0]?.scope).toBe("user");
    expect(items[0]?.title).toBe("Preferred tone");
    expect(items[1]?.scope).toBe("project");
    expect(items[1]?.sourceLabel).toBe("Rubato Lab");
  });

  it("filters by scope and query", () => {
    expect(filterMemoryItems(items, "user", "").map((i) => i.title)).toEqual(["Preferred tone"]);
    expect(filterMemoryItems(items, "project", "").map((i) => i.title)).toEqual(["Settings layout"]);
    expect(filterMemoryItems(items, "all", "4-group").map((i) => i.title)).toEqual(["Settings layout"]);
  });

  it("merges and deduplicates server search hits respecting active scope", () => {
    const byKey = new Map(items.map((item) => [item.key, item]));
    const storeLabels = new Map([["rubato-lab--123456", "Rubato Lab"]]);
    const hits = [
      { store: USER_STORE, path: "preferences/tone.md", description: null, preview: "short" },
      { store: USER_STORE, path: "preferences/tone.md", description: null, preview: "dup" },
      { store: "rubato-lab--123456", path: "reference/api.md", description: "API notes", preview: "preview" },
    ];
    expect(mergeSearchHits({ hits, itemsByKey: byKey, storeLabels, scope: "all", lang: "en" })).toHaveLength(2);
    expect(mergeSearchHits({ hits, itemsByKey: byKey, storeLabels, scope: "user", lang: "en" })).toHaveLength(1);
    const projectResults = mergeSearchHits({ hits, itemsByKey: byKey, storeLabels, scope: "project", lang: "en" });
    expect(projectResults).toHaveLength(1);
    expect(projectResults[0]?.sourceLabel).toBe("Rubato Lab");
    expect(projectResults[0]?.title).toBe("Api");
  });

  it("drops stale pending search responses after deleting a memory and reruns cleanly", async () => {
    let resolvePending!: (value: { results: Array<{ store: string; path: string; description: string | null; preview: string }> }) => void;
    let resolveFresh!: (value: { results: Array<{ store: string; path: string; description: string | null; preview: string }> }) => void;
    let callCount = 0;
    const search = vi.fn(() => {
      callCount += 1;
      return new Promise<{ results: Array<{ store: string; path: string; description: string | null; preview: string }> }>((resolve) => {
        if (callCount === 1) resolvePending = resolve;
        else resolveFresh = resolve;
      });
    });

    let state = startMemorySearch(initialMemorySearchState());
    const firstGen = state.generation;
    const firstHits: Array<readonly { store: string; path: string; description: string | null; preview: string }[] | null> = [];
    const pendingPromise = executeTrackedMemorySearch({
      query: "tone",
      generation: firstGen,
      getGeneration: () => state.generation,
      search,
      onResults: (hits) => {
        state = resolveMemorySearch(state, firstGen, hits);
        firstHits.push(hits);
      },
      onSettled: () => {},
    });

    // User deletes the matching memory while the first search request is still pending.
    const deletedKey = memoryItemKey(USER_STORE, "preferences/tone.md");
    state = invalidateMemorySearch(state, deletedKey);
    expect(state.hits).toBeNull();
    expect(state.deletedKeys).toContain(deletedKey);
    expect(removeMemoryItem(items, deletedKey).map((item) => item.key)).not.toContain(deletedKey);

    // Active query reruns immediately on a new generation.
    state = startMemorySearch(state);
    const secondGen = state.generation;
    const rerunPromise = executeTrackedMemorySearch({
      query: "tone",
      generation: secondGen,
      getGeneration: () => state.generation,
      search,
      onResults: (hits) => {
        state = resolveMemorySearch(state, secondGen, hits);
      },
      onSettled: () => {},
    });

    // Stale first response arrives containing the deleted memory — must be ignored!
    resolvePending({
      results: [{ store: USER_STORE, path: "preferences/tone.md", description: null, preview: "stale" }],
    });
    expect(await pendingPromise).toBe(false);
    expect(firstHits).toEqual([]);
    expect(state.hits).toBeNull();

    // Even if a server hit still names the deleted key, excludedKeys prevents resurrection.
    const mergedWithExclusion = mergeSearchHits({
      hits: [{ store: USER_STORE, path: "preferences/tone.md", description: null, preview: "stale" }],
      itemsByKey: new Map(items.map((item) => [item.key, item])),
      storeLabels: new Map(),
      scope: "all",
      lang: "en",
      excludedKeys: new Set(state.deletedKeys),
    });
    expect(mergedWithExclusion).toEqual([]);

    // Fresh rerun resolves cleanly without the deleted memory.
    resolveFresh({ results: [] });
    expect(await rerunPromise).toBe(true);
    expect(state.hits).toEqual([]);
    expect(state.searching).toBe(false);
  });

  it("supports read-only user-view fallback when user files are unavailable", () => {
    const fallback = parseUserViewResponse({
      exists: true,
      updatedAt: "2026-12-26T00:00:00Z",
      count: 1,
      topics: [
        {
          id: "style",
          title: "Style",
          items: [{ path: "style/tone.md", text: "Keep it brief", conclusion: ["Keep it brief"], updatedAt: null }],
        },
      ],
    });
    const built = buildMemoryItems({
      userFiles: [],
      userViewFallback: fallback,
      stores: [],
      projectFilesByStore: new Map(),
      projectTitlesByRoot: new Map(),
      lang: "en",
    });
    expect(built).toHaveLength(1);
    expect(built[0]?.readOnly).toBe(true);
    expect(built[0]?.preloadedContent).toBe("Keep it brief");
  });
});

describe("rubato-memory parsing & API client", () => {
  beforeEach(() => {
    httpMocks.awaitPrepared.mockReset();
    httpMocks.rubatoFetch.mockReset();
  });

  it("parses stores, files, detail, and search responses defensively", () => {
    expect(parseStoresResponse({ stores: [{ store: "a", files: 2, empty: false }] }).stores).toHaveLength(1);
    expect(parseFilesResponse({ store: "a", files: [{ path: "x.md" }], truncated: false }).files[0]?.kind).toBe("other");
    expect(parseFileDetailResponse({ store: "a", path: "x.md", content: "hi", truncated: false }).content).toBe("hi");
    expect(parseSearchResponse({ engine: "msearch", results: [{ store: "a", path: "x.md", preview: "p" }] }).engine).toBe(
      "msearch",
    );
    expect(() => parseStoresResponse(null)).toThrow();
    expect(() => parseFileDetailResponse({ store: "a" })).toThrow();
  });

  it("handles permission, conflict, and disconnected errors cleanly", async () => {
    httpMocks.awaitPrepared.mockResolvedValue({ httpBaseUrl: "http://mac.local:3773", httpAuthorization: null });
    httpMocks.rubatoFetch.mockResolvedValue(new Response("", { status: 403 }));
    await expect(memoryApi.stores("mac-1" as never)).rejects.toMatchObject({
      code: "unauthorized",
      status: 403,
    });
    expect(httpMocks.rubatoFetch).toHaveBeenCalledWith(
      expect.anything(),
      `http://mac.local:3773${MEMORY_ROUTE}/stores`,
      expect.objectContaining({ method: "POST" }),
    );

    httpMocks.rubatoFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "memory-conflict", message: "Changed elsewhere." } }), {
        status: 409,
      }),
    );
    await expect(callMemoryAction("mac-1" as never, "save-file", {})).rejects.toMatchObject({
      code: "memory-conflict",
      status: 409,
    });

    httpMocks.awaitPrepared.mockResolvedValue(null);
    await expect(memoryApi.stores("mac-1" as never)).rejects.toMatchObject({
      code: "unavailable",
      status: 0,
    });
  });
});
