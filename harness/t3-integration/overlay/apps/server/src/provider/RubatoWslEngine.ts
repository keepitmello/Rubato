import { ProviderDriverKind, ProviderInstanceId, type ServerSettings } from "@t3tools/contracts";

// Apply at read time *before* policy locks. The archive path changes with each
// release; never persist it, rewrite user preferences, or start a second engine.
export function withWslEngine(settings: ServerSettings, env = process.env): ServerSettings {
  const descriptorPath = env.RUBATO_WSL_DESCRIPTOR;
  const bridgeModule = env.RUBATO_BRIDGE_MODULE;
  const catalogueCwd = env.RUBATO_WSL_CATALOGUE;
  if (!descriptorPath || !bridgeModule || !catalogueCwd) return settings;
  const id = ProviderInstanceId.make("rubato");
  const driver = ProviderDriverKind.make("rubato-pi");
  const saved = settings.providerInstances[id];
  if (saved && saved.driver !== driver) return settings;
  return {
    ...settings,
    providerInstances: {
      ...settings.providerInstances,
      [id]: {
        driver, displayName: "Rubato", enabled: true, ...saved,
        config: {
          bridgeModule, descriptorPath, catalogueCwd,
          ...(env.RUBATO_WSL_AGY ? { agyBinaryPath: env.RUBATO_WSL_AGY } : {}),
        },
      },
    },
  };
}
