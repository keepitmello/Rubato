import { createInstructionExtension } from "./instructions.mjs";
import { createTodoExtension } from "./todo.mjs";
import { createRolePromptExtensionFactories } from "./role-prompt.mjs";
import { createElapsedTimeExtensionFactories } from "./elapsed-time.mjs";
import { createBrokenEnvExtensionFactories } from "./broken-env.mjs";
import { createPlainReplyExtension } from "./plain-reply.mjs";
import { createHandoffReturnExtensionFactories } from "./handoff-return.mjs";

/**
 * Build stock-Pi extension factories from the canonical services created by the
 * parent runtime.  No process-global SettingsManager or Senpi import is used.
 */
export function createPromptRulesExtensionFactories({
  settingsManager,
  env = process.env,
  includeInstructions = true,
  includeTodo = true,
  includeElapsedTime = true,
  includeBrokenEnv = true,
  includeHandoffReturn = true,
} = {}) {
  if (!settingsManager) {
    throw new TypeError("prompt-rules requires the parent SettingsManager");
  }
  const factories = [];
  if (includeInstructions) {
    factories.push({
      name: "rubato-prompt-rules",
      factory: createInstructionExtension({ settingsManager, env }),
    });
  }
  if (includeTodo) {
    factories.push({
      name: "rubato-todo",
      factory: createTodoExtension({ env }),
    });
  }
  factories.push(...createRolePromptExtensionFactories({ env }));
  factories.push({ name: "rubato-plain-reply", factory: createPlainReplyExtension(env) });
  if (includeHandoffReturn) {
    factories.push(...createHandoffReturnExtensionFactories({ env }));
  }
  if (includeElapsedTime) {
    factories.push(...createElapsedTimeExtensionFactories({ env }));
  }
  if (includeBrokenEnv) {
    factories.push(...createBrokenEnvExtensionFactories({ env }));
  }
  return factories;
}

export { createInstructionExtension } from "./instructions.mjs";
export { createTodoExtension, TODO_STATE_ENTRY_TYPE } from "./todo.mjs";
export { createRolePromptExtension, createRolePromptExtensionFactories, ROLE_PROMPT_FACTORY_NAME } from "./role-prompt.mjs";
export {
  createElapsedTimeExtension,
  createElapsedTimeExtensionFactories,
  projectElapsedTime,
  formatLocalTimestamp,
  formatElapsedTime,
  isCompanionEnv,
  isCoordinatedChildEnv,
  LOCAL_TIME_PREFIX,
  resolveTeamRunStartedAt,
  recordActiveRunStart,
  readActiveRunStart,
  ELAPSED_TIME_FACTORY_NAME,
  ELAPSED_CLOCK_ENTRY_TYPE,
  RUN_STARTED_AT_ENV,
  ELAPSED_THRESHOLD_ENV,
  DEFAULT_LONG_RUN_THRESHOLD_MS,
  DEFAULT_IDLE_RESET_MS,
  COORDINATED_SPAWN_TOOLS,
} from "./elapsed-time.mjs";
export {
  createBrokenEnvTool,
  createBrokenEnvExtension,
  createBrokenEnvExtensionFactories,
  isUnattendedEnv,
  BROKEN_ENV_FACTORY_NAME,
  REPORT_BROKEN_ENV_TOOL,
  BROKEN_ENV_ACK,
  BROKEN_ENV_CATEGORIES,
  BROKEN_ENV_TOOL_DESCRIPTION,
  BROKEN_ENV_TOOL_PARAMETERS,
  BROKEN_ENV_SEARCH_KEYWORDS,
} from "./broken-env.mjs";
export {
  createHandoffReturnExtension,
  createHandoffReturnExtensionFactories,
  evaluateHandoffReturn,
  extractFinalReplyText,
  buildHandoffBounceMessage,
  classifyTurnOrigin,
  latestTurnOrigin,
  isCompanionAssignedTurn,
  isHandoffChildEnv,
  HANDOFF_RETURN_FACTORY_NAME,
  HANDOFF_RETURN_MESSAGE_TYPE,
  HANDOFF_RETURN_BOUNCE_ENTRY_TYPE,
  HANDOFF_RETURN_HOLD_QUERY_EVENT,
  HANDOFF_RETURN_MAX_CHARS,
  HANDOFF_RETURN_MAX_LINES,
} from "./handoff-return.mjs";

export default createPromptRulesExtensionFactories;
