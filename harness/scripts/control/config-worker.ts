// Built alongside the memory CLI for packaged Node/Electron. Keep the schema
// and JSONC writer in config-core; a CLI installation needs no TypeScript loader.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJsoncSafe } from "../../../packages/rubato-config-core/src/internal/jsonc-parse";
import { RubatoConfigLayerSchema } from "../../../packages/rubato-config-core/src/schema/config";
import { updateRubatoConfig } from "../../../packages/rubato-config-core/src/writer/writer";

function run() {
  const { home, cwd, operation, input } = JSON.parse(readFileSync(0, "utf8"));
  const scope = input.scope ?? "user";
  if (scope !== "user" && scope !== "project") throw new Error("Invalid scope.");
  const dir = scope === "user" ? home : join(cwd, ".rubato");
  const jsonc = join(dir, "rubato.jsonc");
  const json = join(dir, "rubato.json");
  const targetPath = !existsSync(jsonc) && existsSync(json) ? json : jsonc;
  const read = () => parseJsoncSafe<Record<string, unknown>>(existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "{}").data;
  const current = read();
  if (!current || Array.isArray(current) || typeof current !== "object") return { error: "Invalid Rubato JSONC; repair it before changing settings." };
  const choices = RubatoConfigLayerSchema.toJSONSchema({ io: "input", reused: "ref", unrepresentable: "any" });
  if (!operation) return { scope, values: current, choices };
  const path = input.path;
  if (!Array.isArray(path) || !path.length || path.some((k) => typeof k !== "string" || !k || ["__proto__", "prototype", "constructor"].includes(k))) {
    return { error: "Use a non-empty array of property names for path." };
  }
  if (!Object.hasOwn(choices.properties ?? {}, path[0]) || (operation === "set" && !Object.hasOwn(input, "value"))) {
    return { error: "Unknown setting or missing value; inspect config first." };
  }
  // Validate the changed layer, not unrelated legacy/provider-specific keys.
  const layer: Record<string, unknown> = {};
  if (Object.hasOwn(current, path[0])) layer[path[0]] = current[path[0]];
  let parent = layer;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(parent, key)) parent[key] = {};
    const child = parent[key];
    if (!child || Array.isArray(child) || typeof child !== "object") return { error: "Set an array or scalar as a whole." };
    parent = child as Record<string, unknown>;
  }
  const value = operation === "reset" ? undefined : input.value;
  if (value === undefined) delete parent[path.at(-1)];
  else parent[path.at(-1)] = value;
  const checked = RubatoConfigLayerSchema.safeParse(layer);
  if (!checked.success) return { error: "Invalid setting; inspect config choices.", issues: checked.error.issues.map(({ path, code }) => ({ path, code })) };
  process.umask(0o077);
  updateRubatoConfig({ scope, targetPath, edits: [{ path, value }] });
  return { scope, path, saved: true };
}

try { process.stdout.write(JSON.stringify(run())); }
catch { process.stdout.write(JSON.stringify({ error: "Could not read or update Rubato configuration." })); }
