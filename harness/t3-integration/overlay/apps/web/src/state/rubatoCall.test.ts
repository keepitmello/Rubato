import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  nextRingPollDelayMs,
  RING_POLL_MS,
  startRingPollLoop,
  type CallRecord,
} from "./rubatoCall";

const RINGING_CALL: CallRecord = {
  id: "call-1",
  companion: "lea",
  direction: "incoming",
  status: "ringing",
  reason: "quick check-in",
  createdAt: 1,
  answeredAt: null,
  endedAt: null,
  transcript: [],
};

afterEach(() => {
  vi.useRealTimers();
});

describe("nextRingPollDelayMs", () => {
  it("keeps fast 1.5s polling when healthy", () => {
    expect(nextRingPollDelayMs(0)).toBe(RING_POLL_MS);
    expect(nextRingPollDelayMs(-1)).toBe(RING_POLL_MS);
  });

  it("backs off progressively and stays well under the 40s call-agent ring expiry", () => {
    expect(nextRingPollDelayMs(1)).toBe(5_000);
    expect(nextRingPollDelayMs(2)).toBe(10_000);
    expect(nextRingPollDelayMs(3)).toBe(15_000);
    expect(nextRingPollDelayMs(20)).toBe(15_000);
    expect(nextRingPollDelayMs(20)).toBeLessThan(20_000);
  });
});

describe("startRingPollLoop", () => {
  it("delivers an incoming call placed right after outage recovery well before 40s expiry without focus events", async () => {
    vi.useFakeTimers();
    let serviceUp = false;
    let receivedCalls: readonly CallRecord[] = [];
    const stop = startRingPollLoop({
      fetchLive: async () => {
        if (!serviceUp) throw new Error("503");
        return [RINGING_CALL];
      },
      onLive: (calls) => {
        receivedCalls = calls;
      },
    });

    await vi.advanceTimersByTimeAsync(0); // fail #1 -> wait 5s
    await vi.advanceTimersByTimeAsync(5_000); // fail #2 -> wait 10s
    await vi.advanceTimersByTimeAsync(10_000); // fail #3 -> wait 15s
    await vi.advanceTimersByTimeAsync(15_000); // fail #4 -> wait 15s

    await vi.advanceTimersByTimeAsync(1_000);
    serviceUp = true;
    await vi.advanceTimersByTimeAsync(14_000);
    expect(receivedCalls).toEqual([RINGING_CALL]);
    stop();
  });

  it("coalesces focus wake events while a retry request is already in flight", async () => {
    vi.useFakeTimers();
    const wakeRef: { current: (() => void) | null } = { current: null };
    let activeRequests = 0;
    let maxConcurrent = 0;
    const resolvePendingRef: { current: ((calls: readonly CallRecord[]) => void) | null } = { current: null };
    let attempt = 0;

    const stop = startRingPollLoop({
      fetchLive: () => {
        attempt += 1;
        activeRequests += 1;
        maxConcurrent = Math.max(maxConcurrent, activeRequests);
        if (attempt === 1) {
          activeRequests -= 1;
          return Promise.reject(new Error("503"));
        }
        return new Promise<readonly CallRecord[]>((resolve) => {
          resolvePendingRef.current = (calls) => {
            activeRequests -= 1;
            resolve(calls);
          };
        });
      },
      onLive: () => undefined,
      subscribeWake: (wake) => {
        wakeRef.current = wake;
        return () => {
          wakeRef.current = null;
        };
      },
    });

    await vi.advanceTimersByTimeAsync(0); // fail #1 -> wait 5s
    await vi.advanceTimersByTimeAsync(5_000); // attempt #2 in flight
    expect(activeRequests).toBe(1);

    wakeRef.current?.();
    wakeRef.current?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(maxConcurrent).toBe(1);
    expect(attempt).toBe(2);

    resolvePendingRef.current?.([]);
    await vi.advanceTimersByTimeAsync(0);
    stop();
  });

  it("aborts an in-flight request on cleanup and discards a delayed response without side effects", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    const resolveDelayedRef: { current: ((calls: readonly CallRecord[]) => void) | null } = { current: null };
    const onLive = vi.fn();

    const stop = startRingPollLoop({
      fetchLive: (signal) => {
        capturedSignal = signal;
        return new Promise<readonly CallRecord[]>((resolve) => {
          resolveDelayedRef.current = resolve;
        });
      },
      onLive,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(capturedSignal?.aborted).toBe(false);

    stop();
    expect(capturedSignal?.aborted).toBe(true);

    resolveDelayedRef.current?.([RINGING_CALL]);
    await vi.advanceTimersByTimeAsync(0);
    expect(onLive).not.toHaveBeenCalled();
  });

  it("aborts a stalled request after requestTimeoutMs and continues polling", async () => {
    vi.useFakeTimers();
    let calls = 0;
    let firstAborted = false;
    const onLive = vi.fn();

    const stop = startRingPollLoop({
      requestTimeoutMs: 2_000,
      fetchLive: (signal) => {
        calls += 1;
        if (calls === 1) {
          return new Promise<readonly CallRecord[]>((_, reject) => {
            signal.addEventListener("abort", () => {
              firstAborted = true;
              reject(new Error("aborted"));
            });
          });
        }
        return Promise.resolve([RINGING_CALL]);
      },
      onLive,
    });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(firstAborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onLive).toHaveBeenCalledWith([RINGING_CALL]);
    stop();
  });

  it("keeps polling even when a timed-out request ignores abort and resolves late", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const resolveLateRef: { current: ((calls: readonly CallRecord[]) => void) | null } = { current: null };
    const onLive = vi.fn();

    const stop = startRingPollLoop({
      requestTimeoutMs: 2_000,
      fetchLive: () => {
        calls += 1;
        if (calls === 1) {
          // Ignores AbortSignal completely (e.g. non-cancellable credential lookup).
          return new Promise<readonly CallRecord[]>((resolve) => {
            resolveLateRef.current = resolve;
          });
        }
        return Promise.resolve([RINGING_CALL]);
      },
      onLive,
    });

    await vi.advanceTimersByTimeAsync(2_000); // times out -> schedules 5s retry
    // Late fulfillment of attempt #1 must not invoke onLive or stall attempt #2.
    resolveLateRef.current?.([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(onLive).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000); // attempt #2 runs and succeeds
    expect(calls).toBe(2);
    expect(onLive).toHaveBeenCalledWith([RINGING_CALL]);
    stop();
  });
});
