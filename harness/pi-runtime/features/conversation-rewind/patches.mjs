// App rewind stays inside the session.
//
// Stock RPC offers only `fork`, which writes a new session file and replaces the
// session. Replacement shuts the old session down, and its running children and
// teams are suspended under the old id, where nothing resumes them. `rewind`
// moves the leaf within the same session tree (Pi's /tree), so the session id,
// its children and the abandoned branch all stay.
//
// A rewind names the turns the app keeps (`keep`/`skip`), a finished tool step (`step`, the
// call id), which keeps that step's results and drops everything after, or one input
// (`before`, its entry id), which it drops with everything after (the companion room).
// `continue` then runs again from those results with no new message: the same run a
// woken session starts, so the system prompt and tools are composed exactly as they were
// and the request reads the cached prefix.
//
// `continue` with `resume: true` is how the next engine picks up a run a restart stopped
// (pi-server drain.mjs). A drained run stopped at the gate before a model request, so the
// session ends at tool results or at the prompt that started it. A run the drain had to cut
// can end at a call that never got its result: that call gets one saying so, and the model
// decides whether to run it again. A reply cut while it streamed is skipped by the request
// the way every aborted reply is. A run that had already ended is not run again.
import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const IMPORT = 'import { findBeforeTarget, findRewindTarget, findStepTarget, REWIND_MARK, unansweredToolCalls, RESTART_TOOL_RESULT } from "../../rubato-features/conversation-rewind/rewind.mjs";\n';
const ANCHOR = '            case "get_fork_messages": {';

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error("[conversation-rewind:" + label + "] expected anchor is missing");
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error("[conversation-rewind:" + label + "] expected anchor is ambiguous");
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

export function patchRpcRewind(source) {
  if (source.includes("findRewindTarget")) throw new Error("[conversation-rewind:rpc] expected pristine feature seam");
  return replaceOnce(IMPORT + source, ANCHOR, `            case "rewind": {
                if (session.isStreaming || session.isCompacting)
                    return error(id, "rewind", "Interrupt the current turn before rewinding");
                const manager = session.sessionManager;
                const step = command.step !== undefined;
                let targetId;
                try {
                    // A step names where to land; a turn rewind, or a rewind before an input,
                    // names the first entry it drops.
                    targetId = step
                        ? findStepTarget(manager.getBranch(), command.step)
                        : command.before !== undefined
                            ? findBeforeTarget(manager.getBranch(), command.before)
                            : findRewindTarget(manager.getBranch(), { keep: command.keep, skip: command.skip });
                }
                catch (failure) {
                    return error(id, "rewind", failure instanceof Error ? failure.message : String(failure));
                }
                if (targetId === null || (step && targetId === manager.getLeafId()))
                    return success(id, "rewind", { cancelled: false, moved: false, leafId: manager.getLeafId() });
                const from = manager.getLeafId();
                // navigateTree does nothing when asked for the current leaf; give it a tip past it.
                if (targetId === from)
                    manager.appendCustomEntry(REWIND_MARK, { abandoned: true });
                const result = await session.navigateTree(targetId, { summarize: false });
                if (result.cancelled)
                    return success(id, "rewind", { cancelled: true, moved: false, leafId: manager.getLeafId() });
                if (step ? manager.getLeafId() !== targetId : manager.getBranch().some((entry) => entry.id === targetId))
                    return error(id, "rewind", "The rewind did not leave the removed turns");
                // The leaf lives in memory, and a session reopened from its file resumes at
                // its last entry. Writing the landing keeps the rewind across a restart.
                manager.appendCustomEntry(REWIND_MARK, { from });
                return success(id, "rewind", { cancelled: false, moved: true, leafId: manager.getLeafId() });
            }
            case "continue": {
                if (session.isStreaming || session.isCompacting)
                    return error(id, "continue", "Wait for the current turn to finish before continuing");
                const last = session.sessionManager.buildSessionContext().messages.at(-1);
                if (command.resume === true) {
                    const cut = unansweredToolCalls(session.sessionManager.buildSessionContext().messages);
                    if (!last || (last.role === "assistant" && cut.length === 0
                        && last.stopReason !== "aborted" && last.stopReason !== "error"))
                        return success(id, "continue", { continued: false });
                    for (const call of cut) {
                        session.sessionManager.appendMessage({ role: "toolResult", toolCallId: call.id, toolName: call.name,
                            content: [{ type: "text", text: RESTART_TOOL_RESULT }], isError: true, timestamp: Date.now() });
                    }
                    if (cut.length > 0)
                        session._refreshFinalizedContext();
                    void session._startRun().catch(() => {});
                    return success(id, "continue", { continued: true });
                }
                if (last?.role !== "toolResult")
                    return error(id, "continue", "Only a conversation that stops at a tool result can continue without a message");
                // No message is added: the loop answers the tool results already there.
                void session._startRun().catch(() => {});
                return success(id, "continue");
            }
${ANCHOR}`, "rpc-command");
}

export const files = Object.freeze([
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/rubato-features/conversation-rewind/rewind.mjs",
    sourcePath: fileURLToPath(new URL("./rewind.mjs", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  Object.freeze({
    id: "conversation-rewind:rpc",
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/modes/rpc/rpc-mode.js",
    preimageSha256: "ac22c3fc51f351427a575a703706bc72a191271d736fdd213c55a7e4ca50e20e",
    apply: patchRpcRewind,
  }),
  Object.freeze({
    id: "conversation-rewind:continue",
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/core/agent-session.js",
    preimageSha256: "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f",
    // 1.10 folds _runAgentPrompt into _startRun. Continuation has no new trigger:
    // reuse the full run lifecycle without injecting a message or consuming nextTurn.
    apply: (source) => replaceOnce(source, "messages = await this._prepareRun(trigger",
      "messages = trigger === undefined ? [] : await this._prepareRun(trigger", "resume-existing-history"),
  }),
]);

export const feature = Object.freeze({ id: "conversation-rewind", patches, files });
export default feature;
