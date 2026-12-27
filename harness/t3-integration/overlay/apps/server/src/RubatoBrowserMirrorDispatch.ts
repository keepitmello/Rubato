export interface BrowserMirrorServiceLike {
  readonly sessionStart: (input?: Record<string, unknown>) => unknown;
  readonly sessionStop: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly getStatus: (input: Record<string, unknown>) => unknown;
  readonly stopDesktopWorker: (input: Record<string, unknown>) => Promise<unknown>;
  readonly getWorkerProgress?: (input?: Record<string, unknown>) => unknown;
  readonly captureFrame: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly sendInput: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly startRecording: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly stopRecording: (input: Record<string, unknown>) => Promise<unknown>;
}

// Only interactive users may send input: taking over first interrupts running workers.
export function bridgeMayDispatch(action: string, body: Record<string, unknown>) {
  return action === "session-stop" ? body.killBackend !== true :
    ["session-start", "worker-progress", "status", "frame", "record-start", "record-stop"].includes(action);
}

export async function dispatchBrowserMirror(service: BrowserMirrorServiceLike, action: string, body: Record<string, unknown>, bridge: boolean) {
  if (bridge && !bridgeMayDispatch(action, body)) throw new Error("Interactive authorization required.");
  switch (action) {
    case "status":
      return service.getStatus(body);
    case "worker-stop":
      return await service.stopDesktopWorker({ progressPath: body.progressPath, locale: body.locale });
    case "worker-progress":
      return service.getWorkerProgress ? service.getWorkerProgress(body) : { ok: false, steps: [], done: false };
    case "frame":
      return await service.captureFrame(body);
    case "input":
      return await service.sendInput(body);
    case "session-start":
      return service.sessionStart(body);
    case "session-stop":
      return await service.sessionStop(body);
    case "record-start":
      return await service.startRecording(body);
    case "record-stop":
      return await service.stopRecording(body);
    default:
      return { ok: false, error: `Unknown browser-mirror action: ${action}` };
  }
}
