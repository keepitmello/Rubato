import { defineService } from '@earendil-works/chord';

// The published 0.85.1 server routes services, but coding-agent's experimental
// service implementations are source-only. Keep this adaptation at this boundary.
export const Directory = defineService('rubato.session-directory.v1');
export const Management = defineService('rubato.session-management.v1');
export const Control = defineService('rubato.session-control.v1');
export const INPUT_COMMANDS = new Set(['prompt', 'steer', 'follow_up']);
export const COMMANDS = new Set([
  ...INPUT_COMMANDS, 'abort', 'clear_queue', 'get_state', 'get_messages', 'get_entries',
  'get_tree', 'get_session_stats', 'get_available_models', 'get_available_thinking_levels',
  'get_commands', 'get_last_assistant_text', 'get_fork_messages', 'get_service_tier', 'set_model', 'set_companion_model', 'set_thinking_level',
  'set_session_name', 'set_auto_compaction', 'set_auto_retry', 'abort_retry',
  'set_steering_mode', 'set_follow_up_mode', 'compact', 'fork', 'rewind', 'continue', 'reload',
  'get_cache_warming', 'set_session_cache_warming', 'task_control', 'task_send', 'task_cancel', 'task_live_message', 'get_task_snapshot', 'get_awaited_wakes',
  'get_session_auto_compact', 'set_session_auto_compact', 'get_pending_work', 'deliver_session_message',
]);
/** Pi answered the command and refused it; its reason is for the person, not a server fault. */
export class PiCommandRejected extends Error {}
export const UI_METHODS = new Set(['select', 'confirm', 'input', 'editor']);
/** Answered by the task extension: how many approved children still have work to do. */
export const PENDING_WORK_REQUEST = 'rubato.task.pending-work';
/** Answered by the terminal extension: background commands and monitors whose completion will wake the session. */
export const TERMINAL_PENDING_WORK_REQUEST = 'rubato.terminal.pending-work';
/** Clears persisted terminal monitors/background sessions before an intentional unload (e.g. thread archive). */
export const TERMINAL_CLEAR_PERSISTED_REQUEST = 'rubato.terminal.clear-persisted';
/** Answered by the research/media extension: active browser_agent, computer_use, deep_research, and gemini_task jobs. */
export const RESEARCH_PENDING_WORK_REQUEST = 'rubato.research.pending-work';
/** Answered by the codemode extension: active detached eval cells and queued completion notifications. */
export const CODEMODE_PENDING_WORK_REQUEST = 'rubato.codemode.pending-work';
/** Answered by the compaction extension: `{ active, scheduled }` for in-flight wrap-up/compaction/checkpoint vs an idle pre-expiry timer. */
export const AUTO_COMPACT_PENDING_WORK_REQUEST = 'rubato.auto-compact.pending';
export const AUTO_COMPACT_GET_REQUEST = 'rubato.auto-compact.get';
export const AUTO_COMPACT_SET_REQUEST = 'rubato.auto-compact.set';
/** Answered by the terminal extension: the waits an idle agent ended its turn on (pending-work.ts terminalAwaitedWakes). */
export const AWAITED_WAKES_REQUEST = 'rubato.terminal.awaited-wakes';
/** Answered by the goal extension (pi-runtime user-commands-agent goal/extension.mjs): the engine starts, resumes and asks about a lead's goal. */
export const GOAL_START_REQUEST = 'rubato.goal.start';
export const GOAL_RESUME_REQUEST = 'rubato.goal.resume';
export const GOAL_PENDING_REQUEST = 'rubato.goal.pending';
export const json = (value) => JSON.parse(JSON.stringify(value));
