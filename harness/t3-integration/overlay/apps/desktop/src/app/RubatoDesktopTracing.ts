// Wraps desktop's local file tracer so high-frequency 1-3s polling IPC spans are annotated
// as routine (sampled 1/256 when fast and successful by LocalFileSpan), while keeping every
// slow (>= 50ms), errored, or non-polling span intact.
import { routineSpan } from "@t3tools/shared/observability";
import * as Tracer from "effect/Tracer";

export const ROUTINE_SPAN_ATTRIBUTE_KEY = Object.keys(routineSpan)[0]!;

export const ROUTINE_POLLING_SPAN_NAMES: ReadonlySet<string> = new Set([
  "desktop.ipc.window.getLocalEnvironmentBootstraps",
  "desktop.ipc.window.getDatabaseMigrationProgress",
  "desktop.ipc.localEnvironment.getEnabled",
  "desktop.backendConfiguration.resolvePrimaryLabel",
  "desktopBootstrapToken.current",
]);

export const ROUTINE_POLLING_IPC_CHANNELS: ReadonlySet<string> = new Set([
  "desktop:get-local-environment-bootstraps",
  "desktop:get-local-environment-enabled",
  "desktop:get-database-migration-progress",
]);

const IPC_WRAPPER_SPAN_NAMES: ReadonlySet<string> = new Set([
  "desktop.ipc.invoke",
  "desktop.ipc.invokeSync",
  "desktop.ipc.method",
]);

export function wrapDesktopTracerForRoutinePolling(inner: Tracer.Tracer): Tracer.Tracer {
  return Tracer.make({
    span(options) {
      const span = inner.span(options);
      if (ROUTINE_POLLING_SPAN_NAMES.has(options.name)) {
        span.attribute(ROUTINE_SPAN_ATTRIBUTE_KEY, true);
        return span;
      }
      if (!IPC_WRAPPER_SPAN_NAMES.has(options.name)) {
        return span;
      }
      const origAttribute = span.attribute.bind(span);
      span.attribute = (key: string, value: unknown) => {
        origAttribute(key, value);
        if (
          key === "channel" &&
          typeof value === "string" &&
          ROUTINE_POLLING_IPC_CHANNELS.has(value)
        ) {
          origAttribute(ROUTINE_SPAN_ATTRIBUTE_KEY, true);
        }
      };
      return span;
    },
    ...(inner.context ? { context: inner.context } : {}),
  });
}
