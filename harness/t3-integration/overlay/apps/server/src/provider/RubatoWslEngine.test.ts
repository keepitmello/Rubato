import { DEFAULT_SERVER_SETTINGS, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { withWslEngine } from "./RubatoWslEngine.ts";

const env = {
  RUBATO_WSL_DESCRIPTOR: "/home/test/agent/server/connection.json",
  RUBATO_BRIDGE_MODULE: "/runtime/bridge.mjs",
  RUBATO_WSL_CATALOGUE: "/home/test",
};
const id = ProviderInstanceId.make("rubato");

it("offers the distro's engine to both desktop and SSH without writing settings", () => {
  const settings = { ...DEFAULT_SERVER_SETTINGS, providerInstances: {} };
  expect(withWslEngine(settings, {})).toBe(settings);
  expect(withWslEngine(settings, env).providerInstances[id]).toEqual({
    driver: "rubato-pi", displayName: "Rubato", enabled: true,
    config: { descriptorPath: env.RUBATO_WSL_DESCRIPTOR, bridgeModule: env.RUBATO_BRIDGE_MODULE, catalogueCwd: env.RUBATO_WSL_CATALOGUE },
  });
  expect(settings.providerInstances).toEqual({});
});

it("keeps disabled providers disabled and discovers only a distro-local AGY", () => {
  const settings = { ...DEFAULT_SERVER_SETTINGS, providerInstances: {
    [id]: { driver: ProviderDriverKind.make("rubato-pi"), enabled: false, config: { agyBinaryPath: "C:/agy.exe" } },
  } };
  expect(withWslEngine(settings, env).providerInstances[id]?.enabled).toBe(false);
  expect(withWslEngine(settings, env).providerInstances[id]?.config).not.toHaveProperty("agyBinaryPath");
  expect(withWslEngine(settings, { ...env, RUBATO_WSL_AGY: "/bin/agy" }).providerInstances[id]?.config).toMatchObject({ agyBinaryPath: "/bin/agy" });
});
