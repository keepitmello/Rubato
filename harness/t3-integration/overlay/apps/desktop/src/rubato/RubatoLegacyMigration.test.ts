// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off -- A plain vitest file for a plain Electron-side helper.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { LEGACY_LAUNCHD_LABELS, migrateLegacyLaunchAgents, type LegacyMigrationDeps } from "./RubatoLegacyMigration.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true }); });

/** A home with the checkout-era jobs and the person's data, and a launchctl that only records. */
function fixture({ loaded = [...LEGACY_LAUNCHD_LABELS] as string[], plists = [...LEGACY_LAUNCHD_LABELS] as string[], bootoutFails = false } = {}) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-migrate-"));
  roots.push(home);
  const agents = NodePath.join(home, "Library", "LaunchAgents");
  NodeFS.mkdirSync(agents, { recursive: true });
  for (const label of plists) NodeFS.writeFileSync(NodePath.join(agents, `${label}.plist`), "<plist/>");
  // Another Rubato job the app does not replace stays.
  NodeFS.writeFileSync(NodePath.join(agents, "com.keepitmello.rubato.aside-cursor.plist"), "<plist/>");
  const data = {
    conversation: NodePath.join(home, ".rubato-pi", "agent", "sessions", "a.jsonl"),
    auth: NodePath.join(home, ".rubato-pi", "agent", "auth.json"),
    t3: NodePath.join(home, ".rubato", "t3-home", "userdata", "settings.json"),
  };
  for (const file of Object.values(data)) { NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true }); NodeFS.writeFileSync(file, "keep"); }
  const live = new Set(loaded.map((label) => `gui/501/${label}`));
  const calls: string[][] = [];
  const deps: LegacyMigrationDeps = {
    platform: "darwin", home, accountHome: home, uid: 501,
    launchctl: async (args) => {
      calls.push([...args]);
      if (args[0] === "print") return { ok: live.has(args[1]!), stdout: "" };
      if (args[0] === "bootout") { if (bootoutFails) return { ok: false, stdout: "" }; live.delete(args[1]!); return { ok: true, stdout: "" }; }
      return { ok: false, stdout: "" };
    },
    exists: NodeFS.existsSync,
    remove: (file) => NodeFS.rmSync(file, { force: true }),
    writeReceipt: (file, text) => { NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true }); NodeFS.writeFileSync(file, text); },
    log: () => {},
  };
  return { home, agents, data, calls, live, deps };
}

describe("moving a checkout Mac to the packaged app", () => {
  it("boots out and deletes the old engine and updater jobs, and keeps the person's data", async () => {
    const f = fixture();
    const result = await migrateLegacyLaunchAgents(f.deps);
    expect(result).toEqual({ applied: true, skipped: null, removed: [...LEGACY_LAUNCHD_LABELS], failed: [] });
    for (const label of LEGACY_LAUNCHD_LABELS) expect(NodeFS.existsSync(NodePath.join(f.agents, `${label}.plist`))).toBe(false);
    expect(f.calls.filter((call) => call[0] === "bootout")).toEqual([
      ["bootout", "gui/501/com.keepitmello.rubato.engine"], ["bootout", "gui/501/com.keepitmello.rubato.gui-update"]]);
    expect(f.live.size).toBe(0);
    for (const file of Object.values(f.data)) expect(NodeFS.readFileSync(file, "utf8")).toBe("keep");
    expect(NodeFS.existsSync(NodePath.join(f.agents, "com.keepitmello.rubato.aside-cursor.plist"))).toBe(true);
    const receipt = JSON.parse(NodeFS.readFileSync(NodePath.join(f.home, ".rubato-pi", "migrations", "legacy-launchd.json"), "utf8"));
    expect(receipt.removed).toEqual([...LEGACY_LAUNCHD_LABELS]);
  });

  it("is a no-op on a Mac that never had them, and on a second launch", async () => {
    const f = fixture({ loaded: [], plists: [] });
    expect((await migrateLegacyLaunchAgents(f.deps)).removed).toEqual([]);
    expect(f.calls.every((call) => call[0] === "print")).toBe(true);
    const g = fixture();
    await migrateLegacyLaunchAgents(g.deps);
    g.calls.length = 0;
    expect((await migrateLegacyLaunchAgents(g.deps)).removed).toEqual([]);
    expect(g.calls.every((call) => call[0] === "print")).toBe(true);
  });

  it("removes a plist that is not loaded, and boots out a job whose plist is already gone", async () => {
    const f = fixture({ loaded: ["com.keepitmello.rubato.gui-update"], plists: ["com.keepitmello.rubato.engine"] });
    expect((await migrateLegacyLaunchAgents(f.deps)).removed).toEqual([...LEGACY_LAUNCHD_LABELS]);
    expect(f.calls.filter((call) => call[0] === "bootout")).toEqual([["bootout", "gui/501/com.keepitmello.rubato.gui-update"]]);
  });

  it("reports a job launchd would not let go of", async () => {
    const f = fixture({ bootoutFails: true });
    const result = await migrateLegacyLaunchAgents(f.deps);
    expect(result.failed).toEqual([...LEGACY_LAUNCHD_LABELS]);
    expect(result.removed).toEqual([]);
  });

  it("never touches launchd for a test HOME or off macOS", async () => {
    const f = fixture();
    expect(await migrateLegacyLaunchAgents({ ...f.deps, accountHome: NodePath.join(f.home, "someone-else") }))
      .toEqual({ applied: false, skipped: "not-account-home", removed: [], failed: [] });
    expect(await migrateLegacyLaunchAgents({ ...f.deps, platform: "win32" }))
      .toEqual({ applied: false, skipped: "platform", removed: [], failed: [] });
    expect(f.calls).toEqual([]);
    for (const label of LEGACY_LAUNCHD_LABELS) expect(NodeFS.existsSync(NodePath.join(f.agents, `${label}.plist`))).toBe(true);
  });
});
