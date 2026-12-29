import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { mobilePreferencesAtom } from "../../state/preferences";
import { toggleUsageEnvironment } from "../usage/usageEnvironmentSelection";
import { showUsageNotice, useUsageEnvironmentFilter } from "./usageFilter";

// Only the serialized row survives a restart. Exercise the real store's sanitizer and save queue.
const disk = vi.hoisted(() => ({ payload: "{}", updatedAt: 0 }));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    getFirstAsync: async (sql: string) =>
      sql.includes("PRAGMA") ? { user_version: Number.MAX_SAFE_INTEGER } : disk,
    runAsync: async (_sql: string, payload: string, updatedAt: number) => {
      Object.assign(disk, { payload, updatedAt });
    },
    closeAsync: async () => {},
  }),
}));
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null }));
vi.mock("../../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  const preferences = await import("../../persistence/mobile-preferences");
  const database = await import("../../persistence/mobile-database");
  const secure = await import("../../persistence/mobile-secure-storage");
  return {
    layer: preferences.layer.pipe(Layer.provide(Layer.merge(database.layer, secure.layer))),
  };
});

async function launch() {
  const registry = AtomRegistry.make();
  function read() {
    const filters: ReturnType<typeof useUsageEnvironmentFilter>[] = [];
    function Probe() {
      filters.push(useUsageEnvironmentFilter());
      return null;
    }
    renderToString(
      createElement(RegistryContext.Provider, { value: registry }, createElement(Probe)),
    );
    return filters[0];
  }
  registry.mount(mobilePreferencesAtom);
  expect(read()).toBeNull();
  await Effect.runPromise(AtomRegistry.getResult(registry, mobilePreferencesAtom));
  return { ...read()!, close: () => registry.dispose() };
}

it("restores rapid device toggles before showing limits, including none and all", async () => {
  const home = EnvironmentId.make("home");
  const office = EnvironmentId.make("office");
  const cloud = EnvironmentId.make("cloud");
  const environments = [home, office, cloud].map((environmentId) => ({ environmentId }));
  const toggle = (id: EnvironmentId) => (current: ReadonlySet<EnvironmentId> | null) =>
    toggleUsageEnvironment(current, environments, id);
  const first = await launch();
  expect(first.selectedEnvironmentIds).toBeNull();
  await Promise.all([
    first.setSelectedEnvironmentIds(toggle(office)),
    first.setSelectedEnvironmentIds(toggle(cloud)),
  ]);
  first.close();

  const second = await launch();
  expect(second.selectedEnvironmentIds).toEqual(new Set([home]));
  await second.setSelectedEnvironmentIds(toggle(home));
  second.close();

  const third = await launch();
  expect(third.selectedEnvironmentIds).toEqual(new Set());
  await third.setSelectedEnvironmentIds(null);
  third.close();

  const fourth = await launch();
  expect(fourth.selectedEnvironmentIds).toBeNull();
  fourth.close();
});

it("keeps real usage failures but skips signed-out Antigravity and self-renewing Grok", () => {
  const failure = "Office · Rubato · Grok: Grok did not answer.";
  expect(
    [
      "Office · Antigravity: Sign in with Google to see Antigravity limits.",
      "Antigravity: Sign in with Google to see Antigravity limits.",
      "Office · Rubato · Grok: Grok refused the stored token. It renews the next time Rubato uses this account.",
      "Rubato · Cursor: Cursor refused the stored token.",
      failure,
    ].filter(showUsageNotice),
  ).toEqual([failure]);
});
