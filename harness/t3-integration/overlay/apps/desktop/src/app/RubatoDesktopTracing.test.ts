import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";
import { describe, expect, it } from "vite-plus/test";
import {
  ROUTINE_SPAN_ATTRIBUTE_KEY,
  wrapDesktopTracerForRoutinePolling,
} from "./RubatoDesktopTracing.ts";

function makeRecordingTracer() {
  const recorded = new Map<string, Map<string, unknown>>();
  const tracer = Tracer.make({
    span(options) {
      const attrs = new Map<string, unknown>();
      recorded.set(options.name, attrs);
      const native = new Tracer.NativeSpan(options);
      const origAttr = native.attribute.bind(native);
      native.attribute = (k, v) => {
        attrs.set(k, v);
        origAttr(k, v);
      };
      return native;
    },
  });
  return { tracer, recorded };
}

const spanOpts = (name: string): Parameters<Tracer.Tracer["span"]>[0] => ({
  name,
  parent: Option.none(),
  annotations: Context.empty(),
  links: [],
  startTime: 0n,
  kind: "internal" as const,
  root: false,
  sampled: true,
});

describe("wrapDesktopTracerForRoutinePolling", () => {
  it("marks known polling spans as routine immediately", () => {
    const { tracer, recorded } = makeRecordingTracer();
    const wrapped = wrapDesktopTracerForRoutinePolling(tracer);
    wrapped.span(spanOpts("desktop.ipc.window.getLocalEnvironmentBootstraps"));
    expect(
      recorded.get("desktop.ipc.window.getLocalEnvironmentBootstraps")?.get(ROUTINE_SPAN_ATTRIBUTE_KEY),
    ).toBe(true);
  });

  it("marks IPC wrapper spans routine only for polling channels", () => {
    const { tracer, recorded } = makeRecordingTracer();
    const wrapped = wrapDesktopTracerForRoutinePolling(tracer);

    const pollingSpan = wrapped.span(spanOpts("desktop.ipc.invokeSync"));
    pollingSpan.attribute("channel", "desktop:get-local-environment-bootstraps");
    expect(recorded.get("desktop.ipc.invokeSync")?.get(ROUTINE_SPAN_ATTRIBUTE_KEY)).toBe(true);

    const normalSpan = wrapped.span(spanOpts("desktop.ipc.invoke"));
    normalSpan.attribute("channel", "desktop:updates-install");
    expect(recorded.get("desktop.ipc.invoke")?.get(ROUTINE_SPAN_ATTRIBUTE_KEY)).toBeUndefined();
  });
});
