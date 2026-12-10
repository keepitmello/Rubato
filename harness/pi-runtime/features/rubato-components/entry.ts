import { composeRubatoExtension } from "../../../../packages/rubato-runtime/src/extension/compose";
import { createRubatoComponents } from "../../../../packages/rubato-runtime/src/extension/component-list";
import type { SessionClosing } from "../../../../packages/rubato-runtime/src/extension/session-closing";
import type { RubatoComponent } from "../../../../packages/rubato-runtime/src/extension/types";

export { createSessionClosing } from "../../../../packages/rubato-runtime/src/extension/session-closing";

type RubatoExtensionOptions = {
  resolveCwd?: () => string;
  env?: NodeJS.ProcessEnv;
  createTaskOptions?: (module: any) => any;
  sessionClosing?: SessionClosing;
};

// Candidate builds must surface failed registration; the legacy optional startup policy is unchanged.
const candidateLogger = {
  info: (message: string, details?: any) => console.info(message, details),
  warn: (message: string, details?: any) => {
    if (message.includes("ExtensionAPI version mismatch") || message.includes("component skipped")) throw new Error(`${message}: ${JSON.stringify(details)}`);
    console.warn(message, details);
  },
  // The stock loader keeps only the message of a failed inline extension, so the cause has to be
  // in it: on 2026-12-09/10 "registration failed: task" was all any log ever showed.
  error: (message: string, details?: any) => {
    const cause = details?.error;
    const reason = cause instanceof Error ? cause.message : cause === undefined ? "" : String(cause);
    throw new Error(`${message}: ${String(details?.component ?? "unknown")}${reason ? ` (${reason})` : ""}`, { cause });
  },
};

function lazyTaskComponent(options: RubatoExtensionOptions): RubatoComponent {
  return {
    name: "task",
    async register(pi, ctx) {
      const taskModule = await import("#rubato-task-runtime");
      const taskOptions = options.createTaskOptions?.(taskModule);
      await taskModule.createTaskComponent({
        ...(options.env === undefined ? {} : { env: options.env }),
        ...taskOptions,
      }).register(pi, ctx);
    },
  };
}

// Existing components remain the implementation owners.
export const createRubatoComponentExtension = (options: RubatoExtensionOptions = {}) => {
  const { createTaskOptions: _createTaskOptions, sessionClosing, ...componentOptions } = options;
  return composeRubatoExtension(createRubatoComponents(lazyTaskComponent(options), componentOptions), {
    logger: candidateLogger,
    ...(sessionClosing === undefined ? {} : { sessionClosing }),
  });
};

// A task child's components, by name. What a child leaves out (memory: the lead's identity; task:
// everyone but a team member) is decided in bootstrap.mjs, next to the rest of the child surface.
export const createRubatoChildComponentExtension = (options: RubatoExtensionOptions & { components: readonly string[] }) => {
  const { createTaskOptions: _createTaskOptions, components, ...componentOptions } = options;
  const selected = createRubatoComponents(lazyTaskComponent(options), componentOptions)
    .filter((component) => components.includes(component.name));
  return composeRubatoExtension(selected, { logger: candidateLogger });
};

export default createRubatoComponentExtension();
