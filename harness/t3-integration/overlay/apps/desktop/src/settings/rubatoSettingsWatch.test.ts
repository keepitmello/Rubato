import { mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { type ClientSettings } from "@t3tools/contracts";
import { patchRubatoClient, readRubatoClient } from "@t3tools/shared/rubatoClientSettings";
import { expect, it, vi } from "vite-plus/test";
import { desktopSettingsPersistence } from "./rubatoSettingsPersistence.ts";
import { watchSettingsFile } from "./rubatoSettingsWatch.ts";

vi.mock("electron", () => ({}));
it("clears a window's sidebar material to the machine default without reverting another writer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rubato-reset-"));
  const file = join(dir, "client-settings.json");
  const read = () => Effect.runPromise(readRubatoClient(file).pipe(Effect.provide(NodeServices.layer)));
  const patch = async (changes: Partial<ClientSettings>) => {
    await Effect.runPromise(patchRubatoClient(file, structuredClone(changes)).pipe(Effect.provide(NodeServices.layer)));
  };
  try {
    await patch({ sidebarMaterial: "opaque", language: "ko" });
    const bridge = desktopSettingsPersistence(read, patch, () => {});
    const { sidebarMaterial, ...defaults } = (await bridge.getClientSettings())!;
    expect(sidebarMaterial).toBe("opaque");
    await patch({ language: "en" });
    await bridge.setClientSettings(defaults);
    const current = await read();
    expect(current.language).toBe("en");
    expect(current.sidebarMaterial).toBeUndefined();
    expect(JSON.parse(await readFile(file, "utf8"))).not.toHaveProperty("sidebarMaterial");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("refreshes two open windows across disk and server replacements without stale GUI saves clobbering each other", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rubato-live-"));
  const file = join(dir, "client-settings.json");
  const read = () => Effect.runPromise(readRubatoClient(file).pipe(Effect.provide(NodeServices.layer)));
  const write = async (patch: Partial<ClientSettings>) => {
    await Effect.runPromise(patchRubatoClient(file, patch).pipe(Effect.provide(NodeServices.layer)));
  };
  await writeFile(file, '{ "settings": { "uiLanguage": "ko" } }');
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  vi.stubGlobal("StorageEvent", Event);
  const notify: (() => void)[] = [];
  const windows = [0, 1].map(() => desktopSettingsPersistence(read, write, (fn) => notify.push(fn)));
  const snapshots = async () => Promise.all(windows.map(async (bridge) => (await bridge.getClientSettings())!));
  let current = await snapshots();
  const stop = watchSettingsFile(file, async () => { notify.forEach((fn) => fn()); });
  events.addEventListener("storage", () => { void snapshots().then((next) => { current = next; }); });
  try {
    expect(current[0]!.language).toBe("ko");
    await writeFile(file, '{"language":"en"}');
    await vi.waitFor(() => expect(current.map((s) => s.language)).toEqual(["en", "en"]), { timeout: 3000 });
    await Promise.all([
      write({ language: "ko" }),
      windows[0]!.setClientSettings({ ...current[0]!, wordWrap: false }),
      windows[1]!.setClientSettings({ ...current[1]!, inAppNotificationsEnabled: true }),
    ]);
    await vi.waitFor(() => {
      for (const value of current) expect(value).toMatchObject({ language: "ko", wordWrap: false, inAppNotificationsEnabled: true });
    }, { timeout: 3000 });
  } finally {
    stop();
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});


it("coalesces symlink-target replacements without observing unrelated siblings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rubato-linked-"));
  const target = join(dir, "target.json"), link = join(dir, "client-settings.json");
  let stop = () => {};
  try {
    await writeFile(target, "one");
    await symlink(target, link);
    const refresh = vi.fn(async () => {});
    stop = watchSettingsFile(link, refresh);
    await writeFile(join(dir, "unrelated"), "other");
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(refresh).not.toHaveBeenCalled();
    await writeFile(target + ".tmp", "two");
    await rename(target + ".tmp", target);
    await writeFile(target, "three");
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    stop();
    await writeFile(target, "after");
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    await rm(dir, { recursive: true, force: true });
  }
});
