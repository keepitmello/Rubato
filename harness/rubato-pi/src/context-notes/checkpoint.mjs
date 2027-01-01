import { CHECKPOINT_NOTE, NOTE_ENTRY, notePath } from "./protocol.mjs";
import { usesAcpHistory } from "./request-budget.mjs";

// tool_search belongs here: a checkpoint turn may still search for a tool, and activating
// a tool leaves no work for the cut to lose.
export const MANAGEMENT_TOOLS = new Set([
  "tool_search",
  "session_search", "session_read",
  "notes_list_files_by_prefix", "notes_read_file", "notes_search_contents", "notes_write_file",
  "notes_append_to_file", "new_context", "get_context_remaining",
]);

export class CheckpointRefreshRequired extends Error {}

function managementEvalResult(message) {
  if (message?.toolName !== "eval" || message.isError || message.details?.isError) return false;
  const { toolCalls, toolCallCount, cells } = message.details ?? {};
  // Use runtime receipts, not model-supplied code or output text. A detached,
  // failed or incomplete eval must never certify a checkpoint.
  return Array.isArray(cells) && cells.length > 0 && cells.every((cell) => cell.status === "complete") &&
    Array.isArray(toolCalls) && toolCalls.length > 0 && toolCallCount === toolCalls.length &&
    toolCalls.every((call) => call.ok === true && MANAGEMENT_TOOLS.has(call.name));
}

function isSaveOnlyCheckpointTurn(branch, noteIndex) {
  for (let i = noteIndex - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry?.type === "compaction") return false;
    if (entry?.type === "message" && entry.message?.role === "user") return false;
    if (entry?.type === "custom_message") {
      return entry.customType === "rubato-context-checkpoint-request" && entry.details?.saveOnly === true;
    }
  }
  return false;
}

/** A note is a safe checkpoint only if no newer work can be lost by the cut. */
export function assertCheckpointFresh(branch, note, { allowStale = false, allowPendingEval = false } = {}) {
  // A last-resort cut may carry no note at all; there is nothing to check.
  if (allowStale && (note?.id === null || note?.id === undefined)) return;
  const index = branch.findIndex((e) => e.id === note?.id && e.type === "custom" && e.customType === NOTE_ENTRY);
  if (index < 0) throw new Error("현재 가지에서 작업 노트를 찾지 못했어요.");
  if (allowStale) return;
  const noteEntry = branch[index];
  const throughEntryId = noteEntry?.data?.throughEntryId;
  const throughIndex = typeof throughEntryId === "string" && throughEntryId
    ? branch.slice(0, index).findIndex((e) => e.id === throughEntryId)
    : -1;
  // When an async compiler stamps the actual input leaf it read (`throughEntryId`), entries
  // that arrived before the note was appended still lie after `throughIndex` and must keep
  // the note accurately marked uncovered/stale.
  const scanStart = throughIndex >= 0 ? throughIndex + 1 : index + 1;
  const completedBeforeSave = Array.isArray(noteEntry?.data?.completedToolIds)
    ? new Set(noteEntry.data.completedToolIds) : null;
  const saveOnlyTurn = isSaveOnlyCheckpointTurn(branch, index);
  const results = new Map(branch.filter((e) => e.type === "message" && e.message?.role === "toolResult")
    .map((e) => [e.message.toolCallId, e.message]));
  const managementCall = (call) => MANAGEMENT_TOOLS.has(call.name) ||
    (call.name === "eval" && typeof call.id === "string" &&
      (managementEvalResult(results.get(call.id)) || (allowPendingEval && !results.has(call.id))));
  let acpPriorAllowed = false;
  for (const entry of branch.slice(scanStart)) {
    if (entry.type === "custom" && entry.customType === NOTE_ENTRY) continue;
    if (entry.type === "custom_message") {
      throw new CheckpointRefreshRequired("노트 저장 뒤 새 안내나 작업 요청이 도착했어요. 노트를 갱신한 뒤 전환해 주세요.");
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message?.role === "toolResult" && MANAGEMENT_TOOLS.has(message.toolName)) continue;
    if (message?.role === "toolResult" && managementEvalResult(message)) continue;
    if (message?.role === "toolResult" && acpPriorAllowed && completedBeforeSave?.has(message.toolCallId)) continue;
    if (message?.role === "assistant") {
      const calls = Array.isArray(message.content) ? message.content.filter((p) => p?.type === "toolCall") : [];
      // A turn that failed or was stopped before calling any tool did no work to lose.
      if (["error", "aborted"].includes(message.stopReason)) {
        if (calls.length === 0) continue;
      } else if (calls.length > 0 && calls.every(managementCall)) continue;
      // An ACP provider executes multiple tool rounds inside one assistant message appended
      // at turn end, after NOTE_ENTRY was already written mid-turn. Earlier tools that finished
      // before notes_write_file ran were already reflected in the checkpoint; only non-management
      // calls still running or issued after the save make the checkpoint stale.
      else if (completedBeforeSave && usesAcpHistory(message.api) && calls.length > 0 &&
          calls.every((call) => managementCall(call) || completedBeforeSave.has(call.id))) {
        acpPriorAllowed = true;
        continue;
      }
      // A save-only checkpoint turn keeps the window open, so its closing text acknowledgement
      // (with no further tool work) does not make the freshly saved checkpoint stale.
      else if (saveOnlyTurn && calls.length === 0) continue;
    }
    throw new CheckpointRefreshRequired("노트 저장 뒤 새 작업 결과가 생겼어요. 최신 상태를 노트에 저장한 뒤 전환해 주세요.");
  }
}

/**
 * Single shared readiness selector for both prediction (`willRollOnReturnForBranch`) and
 * execution (`rollOnReturn`): returns the fresh checkpoint entry for `(windowId, userId)`,
 * or `undefined` if absent or stale.
 */
export function selectReadyCheckpoint(branch, { windowId, userId, path = CHECKPOINT_NOTE } = {}) {
  if (!Array.isArray(branch) || !windowId) return undefined;
  const noteEntry = branch.findLast((entry) => {
    if (entry?.type !== "custom" || entry.customType !== NOTE_ENTRY) return false;
    try { return notePath(entry.data?.path) === path; }
    catch { return false; }
  });
  if (!noteEntry) return undefined;
  if (noteEntry.data?.windowId !== windowId) return undefined;
  if ((noteEntry.data?.throughUserId ?? null) !== (userId ?? null)) return undefined;
  if (!String(noteEntry.data?.text ?? "").trim()) return undefined;
  // A speculative handoff that omitted closing-window records is incomplete coverage and must
  // not be auto-committed as a fully covered zero-cost rollover on return.
  if (Number(noteEntry.data?.omittedCount) > 0) return undefined;
  try {
    assertCheckpointFresh(branch, { id: noteEntry.id });
    return noteEntry;
  } catch {
    return undefined;
  }
}
