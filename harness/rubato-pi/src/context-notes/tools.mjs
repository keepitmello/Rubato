import { historyNotesEnabled } from "./config.mjs";
import { SUMMARY_SESSION_TOOL_ERROR } from "./mode-policy.mjs";

export const CONTEXT_NOTES_TOOL_NAMES = Object.freeze([
  "notes_list_files_by_prefix", "notes_read_file", "notes_search_contents", "notes_write_file",
  "notes_append_to_file", "new_context", "get_context_remaining",
]);

// In notes mode all seven tools are active from the start, in one fixed order; summary
// mode takes them away. They were search-exposed from 2026-09-25 to save ~1.6k tokens a
// request, and then they went unused: sessions reading history fell from 24% (on,
// 9/13-9/25) to 7%. A checkpoint also had to spend a turn searching for new_context, and
// on 2026-10-12 that turn did not fit and stopped a full Astra window. A mid-session
// change of the loadout is declared in place (`toolsAdded`/`toolsRemoved`), so turning
// them on or off does not rewrite the cached prefix.
export function syncNotesToolActivation(pi, enabled) {
  if (typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
  const notes = new Set(CONTEXT_NOTES_TOOL_NAMES);
  const current = pi.getActiveTools();
  // Only add what is missing and only remove what is present: a resync never moves a tool.
  const next = enabled
    ? [...current, ...CONTEXT_NOTES_TOOL_NAMES.filter((name) => !current.includes(name))]
    : current.filter((name) => !notes.has(name));
  if (next.length !== current.length) pi.setActiveTools(next);
}

// Flat tool names preserve the Codex operations across providers whose function
// names cannot contain periods. TypeBox comes from the pinned senpi installation.
export function createContextNotesTools(getController, T, notesActive = historyNotesEnabled) {
  const optional = (type) => T.Optional(type);
  const str = () => T.String();
  const int = (max = 100) => optional(T.Integer({ minimum: 1, maximum: max }));
  const flag = () => optional(T.Boolean());
  const definitions = [
    ["notes_list_files_by_prefix", "작업 노트 목록", "List virtual note paths in the current session and branch (including read-only auto-generated user.md after a window change). These are not filesystem paths.",
      { prefix: optional(str()), max_results: int(), after_path: optional(str()),
        file_order_by: optional(T.Union(["name", "created_at", "updated_at"].map((v) => T.Literal(v)))),
        file_order: optional(T.Union([T.Literal("ascending"), T.Literal("descending")])) }, (c, p) => c.store.noteList(p)],
    ["notes_read_file", "작업 노트 읽기", "Read virtual notes by inclusive 1-based lines (negative lines count from the end), or offset_chars/limit_chars for character paging. Follow the returned continuation. After a window change, read now.md (working state) and user.md (auto-generated read-only prior user exchanges).",
      { path: str(), start_line: optional(T.Integer()), stop_line: optional(T.Integer()),
        offset_chars: optional(T.Integer({ minimum: 0 })), limit_chars: int(20000) },
      (c, p) => {
        if (p.offset_chars !== undefined || p.limit_chars !== undefined) {
          if (p.start_line !== undefined || p.stop_line !== undefined) throw new Error("줄 범위와 문자 범위를 함께 지정하지 마세요.");
          return c.store.noteReadChars(p);
        }
        return c.store.noteRead(p);
      }],
    ["notes_search_contents", "작업 노트 검색", "Search note lines by case-sensitive literal substring. Read matching files for details.",
      { query: T.String({ minLength: 1, maxLength: 2000 }), path_prefix: optional(str()),
        max_files: int(50), max_matches_per_file: int(50), recent_file_first: flag(), after_path: optional(str()) }, (c, p) => c.store.noteSearch(p)],
    ["notes_write_file", "작업 노트 저장", "Create or replace a working note (save to now.md for a new_context checkpoint; other paths are reference material; user.md is auto-generated read-only and cannot be written). Save goal, decisions, failed approaches, progress, next steps and original item references. Maximum 1,000,000 UTF-8 bytes per note.",
      { path: str(), text: str() }, (c, p, ctx, id, signal) => c.writeNote(p, ctx, { operationId: id, signal }), "sequential"],
    ["notes_append_to_file", "작업 노트에 추가", "Append exactly the supplied text, without an automatic newline (user.md is auto-generated read-only and cannot be appended to). Note writes persist independently of the active context.",
      { path: str(), text: str() }, (c, p, ctx, id, signal) => c.writeNote(p, ctx, { append: true, operationId: id, signal }), "sequential"],
    ["new_context", "새 문맥 창으로 전환", "Start a fresh context window without summarizing, keeping files, jobs, and history intact. Save a current checkpoint to now.md first; running work tools afterward invalidates it. Commits at the tool-round boundary and continues in the fresh window.",
      {}, (c, _p, ctx, _id, signal) => c.requestWindow(ctx, signal), "sequential"],
    ["get_context_remaining", "남은 문맥 확인", "Get the input budget, current estimate and window IDs. Save a checkpoint to now.md before the budget is exhausted.",
      {}, (c) => ({ ...c.usage(), window: c.window, mode: "history-notes" })],
  ];
  return definitions.map(([name, label, description, properties, action, executionMode = "parallel"]) => ({
    // Declared direct: a search-exposed tool is pulled back by tool_search on every
    // session_start, which switched the notes tools off whenever the app reattached.
    name, label, description, exposure: "direct", executionMode,
    parameters: T.Object(properties, { additionalProperties: false }),
    async execute(id, params, signal, _onUpdate, ctx) {
      signal?.throwIfAborted();
      if (!notesActive()) throw new Error(SUMMARY_SESSION_TOOL_ERROR);
      const controller = getController(ctx);
      controller.refresh(ctx);
      if (controller.fatal) throw new Error(controller.fatal);
      const started = Date.now();
      try {
        const value = await action(controller, params, ctx, id, signal);
        const text = JSON.stringify(value);
        controller.record("tool_completed", { name, window_id: controller.window.windowId, duration_ms: Date.now() - started, output_chars: text.length, output_utf8_bytes: Buffer.byteLength(text),
          image_base64_chars: 0 });
        return { content: [{ type: "text", text }], details: { contextNotes: true } };
      } catch (error) {
        try { controller.record("tool_failed", { name, window_id: controller.window.windowId, duration_ms: Date.now() - started }); } catch {}
        throw error;
      }
    },
  }));
}
