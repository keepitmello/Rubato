/** Model-facing tool.description rewrites. Unknown names pass through unchanged. */

export const SLIM_DESCRIPTIONS = Object.freeze({
  todo: "Track phased tasks named by their verbatim text. Task and phase text uses the user's conversational language (Korean conversation -> Korean tasks). One op per call, batched with real work. done/start/drop take the exact task or phase text from the latest todo result (view if lost). A user multi-step plan must init every item as its own task before working. Ops: init, start, done, drop, rm, append, view.",

  Agent:
    "Start one child agent using exactly one of model or preset. Omit effort unless an explicit override is required. model is a complete provider/model id; missing models fail closed (no fallback). Write the prompt in English. Spawns are async and return agentId immediately. If no independent work remains, end the turn; otherwise keep working. Pass summary (one line, ≤80 chars). AgentSend continues an existing child; Agent always spawns. AgentCancel ends a child. A completion carries a status pointer and its result file path; read that file.",

  AgentSend:
    "Send a follow-up to a child, keyed by agentId. A running child is steered immediately. A finished resident child is revived; disposed, evicted, cancelled and terminal-errored children stay closed.",


  AgentCancel:
    "Cancel a running child and release its resources. Terminal and not resumable. Cancelling a child that is not running is a no-op.",

  team_create:
    "Create a team run from a named spec or an inline spec. The current session is the lead. Before spawning, read agent-taskforce LEAD.md and runtimes/pi.md, then present the smallest intent/roster proposal and wait for explicit confirmation. inline_spec takes precedence over team_name. Members run as background children. Each member needs kind owner|verifier and an exact model from the same live catalog as Agent; effort is optional. Write member prompts in English. Returns invalid_arguments, spec_error, or runtime_error on failure. To change a running team's roster, add with team_add_member or remove with team_shutdown_request (find them via tool_search); do not create a second team.",

  memory:
    'Write markdown memories in the Rubato memory repo; changes auto-commit. Before creating a file, find the one that already owns the question with memory_search. Frontmatter description is required on create; read_only: "true" blocks modification. Ops: str_replace, insert, delete, rename, update_description, create. Paths must be inside the memory repo. Keep [[path]] references consistent when creating or deleting.',

  memory_apply_patch:
    "Apply a codex-style patch to memory files, then auto-commit. Required: reason (commit message), input (*** Begin Patch ... *** End Patch). Paths must be inside the memory repo. read_only files cannot be modified.",

  bash: "Execute a shell command in a PTY-backed session. Set run_in_background:true for long-lived or interactive processes (returns bash_id; steer with bash_input, read with bash_output, stop with kill_bash). Use monitor instead of sleep or poll loops to wait on state. Foreground commands auto-detach after ~60s; timeout sets the kill deadline in seconds.",

  monitor:
    "Subscribe instead of polling. Pass exactly one of command or path. command: PTY output lines matching filter become events; path: one file, fires once (create default; use modify if the file already exists); path takes no filter or persistent. Returns bash_id; peek bash_output, stop kill_bash. Identical consecutive line batches are deduped. Delegate and teammate completion, failure and permission arrive as notifications with the result file path.",

  tool_search:
    "Search the catalog of available tools by capability; matched tools are activated and are callable immediately after this result. Most tools start inactive: search before saying something cannot be done, and search for any tool you are told about but do not have.",

  report_broken_environment:
    "Report a broken task, missing external prerequisite, or misconfigured environment during an unattended run when you cannot fix it within your own authority (for example, expired auth or credentials, out-of-scope harness or tool failures, or missing external dependencies). Fix issues within your own scope directly instead of reporting them. Name the broken component, symptom, and minimal context needed to reproduce it. Do not include secret values, tokens, passwords, credentials, or raw file contents. Returns a fixed acknowledgment; nobody will answer during this run.",
});

// Set by the session-link extension (agent-allocation.mjs installToolDescriptionAllocation): the
// seats from Settings › Models that Agent and team_create descriptions end with. This file ships
// alone into the stock package, so the text comes through the process instead of an import.
const DESCRIPTION_SUFFIX = Symbol.for("rubato.toolDescriptionSuffix.v1");

function suffixFor(name) {
  const suffix = globalThis[DESCRIPTION_SUFFIX];
  if (typeof suffix !== "function") return "";
  try {
    const text = suffix(name);
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

/**
 * @param {unknown} name
 * @param {unknown} original
 */
export function slimToolDescription(name, original) {
  if (typeof name !== "string") return original;
  const slim = SLIM_DESCRIPTIONS[name];
  const base = typeof slim === "string" ? slim : original;
  const suffix = suffixFor(name);
  return suffix && typeof base === "string" && !base.endsWith(suffix) ? base + suffix : base;
}
