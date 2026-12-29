// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const postRubato = vi.fn();
vi.mock("./rubatoHttp", () => ({ postRubato: (...args: unknown[]) => postRubato(...args) }));
vi.mock("./environments", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePrimaryEnvironmentId: () => "mac",
}));
vi.mock("./session", async (importOriginal) => {
  const Option = await import("effect/Option");
  return { ...(await importOriginal<object>()), usePreparedConnection: () => Option.some({}) };
});

const { __resetRubatoUpdateCheckForTests, checkRubatoUpdate, useRubatoUpdateCheck } = await import("./rubatoApp");
const { renderToStaticMarkup } = await import("react-dom/server");
const { RubatoAboutSection, RubatoUpdateDot, jobDescription, runningJob, waitForRestart } = await import("../components/settings/RubatoAboutSection");

const mac = "mac" as EnvironmentId;
const update = { available: true, commits: 2, changes: [] };

function Probe({ environmentId }: { environmentId: EnvironmentId | null }) {
  const { check, error } = useRubatoUpdateCheck(environmentId);
  return <p>{error ?? (check ? `available=${check.available}` : "none")}</p>;
}

// Settings reads one check: the nav dot next to General and the About rows share it,
// so opening Settings does not fetch the Rubato checkout twice.
describe("the shared Rubato update check", () => {
  beforeEach(() => {
    __resetRubatoUpdateCheckForTests();
    postRubato.mockReset();
    postRubato.mockResolvedValue(update);
  });
  afterEach(() => vi.useRealTimers());

  it("reuses a fresh result and checks again when asked", async () => {
    await Promise.all([checkRubatoUpdate(mac, false), checkRubatoUpdate(mac, false)]);
    await checkRubatoUpdate(mac, false);
    expect(postRubato).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(<Probe environmentId={mac} />)).toContain("available=true");

    await checkRubatoUpdate(mac, true);
    expect(postRubato).toHaveBeenCalledTimes(2);
  });

  it("checks again once the result is ten minutes old", async () => {
    vi.useFakeTimers({ now: 0 });
    await checkRubatoUpdate(mac, false);
    vi.setSystemTime(10 * 60_000);
    await checkRubatoUpdate(mac, false);
    expect(postRubato).toHaveBeenCalledTimes(2);
  });

  it("does not show one environment's result for another", async () => {
    await checkRubatoUpdate(mac, false);
    expect(renderToStaticMarkup(<Probe environmentId={"other" as EnvironmentId} />)).toContain("none");
  });

  it("keeps the failure reason and retries on the next open", async () => {
    postRubato.mockRejectedValueOnce(new Error("offline"));
    await checkRubatoUpdate(mac, false);
    expect(renderToStaticMarkup(<Probe environmentId={mac} />)).toContain("offline");
    await checkRubatoUpdate(mac, false);
    expect(postRubato).toHaveBeenCalledTimes(2);
  });

  it("marks General in the settings nav only while an update is waiting", async () => {
    postRubato.mockResolvedValueOnce({ available: false, commits: 0, changes: [] });
    await checkRubatoUpdate(mac, false);
    expect(renderToStaticMarkup(<RubatoUpdateDot />)).toBe("");

    await checkRubatoUpdate(mac, true);
    const dot = renderToStaticMarkup(<RubatoUpdateDot />);
    expect(dot).toContain('role="status"');
    expect(dot).toContain("2");
  });
});

// About follows its restart until the job reports: a failure before the app quits
// frees the button with the reason instead of leaving it spinning.
describe("following a restart from About", () => {
  const status = (result: object | null, busy = false) => ({ busy, result, log: "/logs/update.log" });
  beforeEach(() => postRubato.mockReset());
  afterEach(() => vi.useRealTimers());

  it("reports the failure of its own job, not an older one", async () => {
    postRubato
      .mockResolvedValueOnce(status({ token: "old", kind: "update", status: "failed", message: "old failure" }, true))
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce(status({ token: "mine", kind: "restart", status: "failed", message: "The restart did not finish (1)." }));
    const outcome = await waitForRestart(mac, "mine", 1);
    expect(outcome).toEqual({ failed: true, message: "The restart did not finish (1).", log: "/logs/update.log" });
  });

  it("ends quietly when its job succeeds without an app to reopen", async () => {
    postRubato.mockResolvedValue(status({ token: "mine", kind: "restart", status: "succeeded", message: null }));
    expect((await waitForRestart(mac, "mine", 1)).failed).toBe(false);
  });

  it("says the restart never started when no job took the lock", async () => {
    vi.useFakeTimers({ now: 0 });
    postRubato.mockResolvedValue(status({ token: "other", kind: "update", status: "succeeded", message: null }));
    const outcome = waitForRestart(mac, "mine", 1_000);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(outcome).resolves.toMatchObject({ failed: true, message: expect.stringContaining("did not start") });
  });
});

// An update or restart is scheduled, not waited on: the page shows what the job waits for and
// offers the second press that stops the wait.
describe("a scheduled update or restart", () => {
  type Status = Parameters<typeof runningJob>[0];
  const job = (stage: "building" | "draining", now = false) => ({ token: "j1", stage, now });
  const status = (running: NonNullable<Status["job"]> | null, result: Status["result"] = null, busy = true): Status =>
    ({ busy, job: running, result, log: "/logs/update.log" });

  it("reads the running job and its kind from the updater", () => {
    expect(runningJob(status(job("building"), { token: "j1", kind: "update", status: "running", message: null })))
      .toEqual({ token: "j1", kind: "update", stage: "building", now: false });
    // Too new to have written its result yet: a restart from this page.
    expect(runningJob(status(job("draining"), { token: "older", kind: "update", status: "succeeded", message: null })))
      .toMatchObject({ kind: "restart", stage: "draining" });
    expect(runningJob(status(job("building"), null, false))).toBeNull();
    expect(runningJob(status(null))).toBeNull();
  });

  it("says the person can keep working, and what the second press changes", () => {
    const restart = { token: "j1", kind: "restart" as const, stage: "building" as const, now: false };
    const descriptions = [
      jobDescription(restart),
      jobDescription({ ...restart, kind: "update" }),
      jobDescription({ ...restart, stage: "draining" }),
      jobDescription({ ...restart, now: true }),
      jobDescription({ ...restart, stage: "draining", now: true }),
    ];
    expect(descriptions.every((text) => text.length > 0)).toBe(true);
    expect(new Set(descriptions).size).toBe(5);
  });
});

it.each([true, false])("only source Settings polls for source restart jobs (packaged: %s)", async (packaged) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const bridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const release = { currentVersion: "0.2.46", phase: "up-to-date" };
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: { rubatoRelease: {
    getInfo: async () => ({ isPackaged: packaged, version: release.currentVersion }),
    getState: async () => packaged ? release : null,
    onState: () => () => {},
  } } });
  __resetRubatoUpdateCheckForTests();
  postRubato.mockReset().mockResolvedValue({ available: false, busy: false, job: null, result: null });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => { root.render(<RubatoAboutSection />); });
    if (packaged) {
      expect(container.textContent).toContain("v0.2.46");
      expect(postRubato).not.toHaveBeenCalled();
    }
    postRubato.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    const statusReads = () => postRubato.mock.calls.filter(([, , action]) => action === "restart-status").length;
    expect(statusReads()).toBe(packaged ? 0 : 20);
    const setVisibility = (next: DocumentVisibilityState) => {
      visibility.mockReturnValue(next);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    };
    setVisibility("hidden");
    postRubato.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(statusReads()).toBe(0);
    setVisibility("visible");
    await act(async () => {});
    expect(statusReads()).toBe(packaged ? 0 : 1);
  } finally {
    act(() => root.unmount());
    visibility.mockRestore();
    if (bridge) Object.defineProperty(window, "desktopBridge", bridge);
    else Reflect.deleteProperty(window, "desktopBridge");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
