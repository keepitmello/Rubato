import { createHash } from "node:crypto";
import path from "node:path";

const CONFIG_MESSAGES = Object.freeze({
  "no-eligible-account": "No eligible Antigravity ACP account is configured. Enable an official rubato-lead account with an absolute binary path and personal OAuth in T3 settings; refusing to use ambient CLI login.",
  "invalid-settings": "Antigravity account settings are invalid JSON. Repair T3 settings.json before starting a child.",
});

/** Only authored configuration diagnostics may cross the public runner boundary. */
export class AgyAccountConfigurationError extends Error {
  #code;
  constructor(code) {
    super(CONFIG_MESSAGES[code]);
    this.name = "AgyAccountConfigurationError";
    this.#code = code;
  }
  static publicMessage(error) {
    return error instanceof AgyAccountConfigurationError ? CONFIG_MESSAGES[error.#code] : undefined;
  }
}

export function parseAgySettings(raw) {
  try {
    const settings = JSON.parse(raw);
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error();
    return settings;
  } catch {
    throw new AgyAccountConfigurationError("invalid-settings");
  }
}

function flagsOf(instance) {
  return new Map(instance?.environment?.map(({ name, value }) => [name, value]));
}

export function eligibleAgyInstances(instances) {
  return Object.entries(instances ?? {}).filter(([, instance]) => {
    const flags = flagsOf(instance);
    return instance?.enabled && instance.driver === "antigravity" &&
      flags.get("RUBATO_LOCAL_AGY_AGENT") === "rubato-lead" &&
      !flags.get("RUBATO_LOCAL_AGY_LOGIN") &&
      path.isAbsolute(instance.config?.binaryPath ?? "") &&
      (!instance.config?.authMethod || instance.config.authMethod === "oauth-personal");
  });
}

export function isIsolatedAgyInstance(instance) {
  return /^(1|true)$/i.test(flagsOf(instance).get("RUBATO_LOCAL_AGY_ISOLATED") ?? "");
}

export function agyBracketTag(instance) {
  return /\[([^\]]+)\]\s*$/.exec(String(instance?.displayName ?? "").trim())?.[1].trim() ?? "";
}

export function agyAccountRawLabel(instanceId, instance, accountNames) {
  const isolated = isIsolatedAgyInstance(instance);
  const key = isolated ? instanceId : "agy-cli";
  const custom = typeof accountNames?.[key] === "string" ? accountNames[key].trim() : "";
  if (custom) return custom;
  const tag = agyBracketTag(instance);
  if (tag) return tag;
  const display = String(instance?.displayName ?? "").trim();
  if (display && !/^(antigravity|루바토\s*리드)$/i.test(display)) return display;
  return isolated ? instanceId : "main";
}

export function isPrimaryAgySlotId(instanceId) {
  return /^agy-rubato-lead-main\d*$/i.test(String(instanceId ?? ""));
}

/**
 * Resolves the primary Antigravity account: an account explicitly labeled `main`/`default`,
 * otherwise the non-isolated CLI login, otherwise an account assigned the primary `main` slot.
 * Isolated sub accounts are never auto-promoted to primary.
 */
export function primaryAgyInstance(settings) {
  const eligible = eligibleAgyInstances(settings?.providerInstances);
  return eligible.find(([id, instance]) => /^(main|default)$/i.test(
    agyAccountRawLabel(id, instance, settings?.rubatoAccountNames),
  ))
    ?? eligible.find(([, instance]) => !isIsolatedAgyInstance(instance))
    ?? eligible.find(([id]) => isPrimaryAgySlotId(id));
}

export function agyInstanceProfile(instanceId, instance, stateDir, home) {
  return isIsolatedAgyInstance(instance)
    ? path.join(stateDir, "providers", "antigravity", createHash("sha256").update(instanceId).digest("hex"))
    : path.join(home, ".gemini");
}

export function primaryAgyProfileArgs(settings, stateDir, home) {
  const selected = primaryAgyInstance(settings);
  if (!selected) throw new AgyAccountConfigurationError("no-eligible-account");
  const [id, instance] = selected;
  return isIsolatedAgyInstance(instance)
    ? ["--gemini-dir", agyInstanceProfile(id, instance, stateDir, home), "--app-data-dir", "antigravity-acp"]
    : [];
}
