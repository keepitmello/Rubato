import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeMcpServerDeclaration, validateNodeEntryAsset } from "../../pi-runtime/features/mcp-producers/registry.mjs";

const configPath = home => join(home, "mcp.json");
const record = value => value && typeof value === "object" && !Array.isArray(value);

function read(home) {
  let raw;
  try { raw = readFileSync(configPath(home), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return { mcpServers: {} };
    throw new Error("Could not read Rubato MCP configuration.");
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { /* Never echo JSON parse fragments containing credentials. */ }
  if (!record(parsed?.mcpServers)) throw new Error("Invalid Rubato MCP configuration.");
  return parsed;
}

function checkName(name) {
  if (typeof name !== "string" || !/^[\w-]+$/.test(name) ||
    ["__proto__", "constructor", "prototype", "_ast_grep", "rubato-memory", "rubato-tools"].includes(name)) {
    throw new Error("Use a unique MCP name with letters, digits, underscores or hyphens.");
  }
}

function normalize(name, config, cwd) {
  checkName(name);
  const server = normalizeMcpServerDeclaration(name, config, { registrationCwd: cwd });
  // The producer format also accepts HTTP and proxy; McpService.start rejects both.
  if (server.type !== "stdio" || server.exposure === "proxy") throw new Error("Use stdio with auto, direct or search exposure.");
  return server;
}

// Called at session assembly, before the MCP extension takes its registry snapshot.
// Keep a missing executable or stale entry isolated from the built-in producers.
export function registerUserMcpServers(registry, { cwd, env = process.env, home = env.RUBATO_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".rubato") }) {
  let servers;
  try { servers = read(home).mcpServers; } catch { return { invalidConfig: true }; }
  const failed = [];
  for (const [name, config] of Object.entries(servers)) {
    try {
      const server = normalize(name, config, cwd);
      if (server.enabled) registry.registerMcpServer(name, config, { registrationCwd: cwd, sourcePath: configPath(home) });
    } catch { failed.push(name); }
  }
  return { failed };
}

function describe(name, config, cwd) {
  try {
    const server = normalize(name, config, cwd);
    validateNodeEntryAsset(server);
    const { type, enabled, exposure, lifecycle, env, args } = server;
    return { name, type, enabled, exposure, lifecycle, envKeys: Object.keys(env ?? {}), argumentCount: args.length };
  } catch { return { name, invalid: true }; }
}

export const mcp = {
  description: "Rubato stdio MCP servers loaded when a session starts. For T3's server-owned MCP connections, show server and patch mcpServers there. Command, arguments and environment values stay private.",
  operations: {
    set: "Replace {name,config:{command,args?:string[],env?:object,cwd?,enabled?,exposure?,lifecycle?,includeTools?,excludeTools?,directTools?,startupTimeoutMs?,connectTimeoutMs?,requestTimeoutMs?,idleTimeoutMin?}}. Use secret references for credentials.",
    enabled: "Toggle {name,enabled:boolean} without replacing private settings.",
    remove: "Remove {name}.",
  },
  async show({ home, cwd }) {
    const servers = read(home).mcpServers;
    return {
      values: Object.entries(servers).map(([name, config]) => describe(name, config, cwd)),
      choices: { name: Object.keys(servers), type: ["stdio"], exposure: ["auto", "direct", "search"], lifecycle: ["lazy", "eager", "keep-alive"] },
    };
  },
  async change({ home, cwd }, operation, { name, config, enabled }) {
    checkName(name);
    const data = read(home);
    const servers = data.mcpServers;
    if (operation !== "set" && !Object.hasOwn(servers, name)) throw new Error("Unknown MCP server.");
    if (operation === "remove") delete servers[name];
    else {
      if (operation === "enabled" && typeof enabled === "boolean") config = { ...servers[name], enabled };
      else if (operation !== "set") throw new Error("Choose set, enabled (boolean) or remove.");
      const server = normalize(name, config, cwd);
      try { validateNodeEntryAsset(server); }
      catch { throw new Error("Check the Node entry file and working directory for this MCP server."); }
      servers[name] = config;
    }
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = configPath(home);
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } finally { rmSync(temp, { force: true }); }
    return operation === "remove" ? { name, removed: true } : describe(name, config, cwd);
  },
};
