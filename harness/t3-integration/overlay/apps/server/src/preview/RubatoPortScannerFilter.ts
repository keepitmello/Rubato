/**
 * Identifies internal agent-harness processes whose listening ports are RPC/bridge
 * plumbing rather than user dev servers. T3's PortScanner already hides direct children
 * of the T3 server (`ppid === serverPid`), but Rubato's approval wrapper
 * (`agy-acp-approval.mjs`) sits between the server and `agy acp`, making `agy` a
 * grandchild whose internal language-server HTTP ports would otherwise surface in the
 * thread's Servers list.
 */

const INTERNAL_BASENAMES = new Set([
  "agy",
  "agy.exe",
  "agy_acp_server",
  "agy_acp_server.par",
  "agy_acp_server.exe",
  "language_server_macos",
  "language_server_macos_arm",
  "language_server_linux_x64",
  "language_server_linux_arm",
  "language_server_windows_x64.exe",
]);

const INTERNAL_SCRIPT_BASENAMES = new Set([
  "agy-acp-approval.mjs",
  "agy-mcp-server.mjs",
]);

const INTERNAL_RUBATO_SCRIPT_SUFFIXES = [
  "/agy-fast/mcp-server.mjs",
  "/rubato-features/child-runtime/child-rpc-entry.mjs",
  "/pi-server/src/rpc-worker.mjs",
  "/rubato-components/extensions/rubato-memory-mcp.js",
  "/engine/plugin/extensions/rubato-memory-mcp.js",
];

const INTERNAL_ARG_TOKENS = new Set([
  "acp-mcp-bridge",
  "acp-mcp-call",
]);

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function basename(token: string): string {
  const normalized = token.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

/**
 * Extracts argv tokens from either macOS `ps -E -ww -o command=` (space-delimited,
 * with `KEY=VALUE` environment entries appended after argv) or Linux `/proc/<pid>/cmdline`
 * (NUL-delimited).
 */
export function extractArgvTokens(commandLine: string): ReadonlyArray<string> {
  if (!commandLine) return [];
  if (commandLine.includes("\0")) {
    return commandLine.split("\0").filter((token) => token.length > 0);
  }
  const tokens: string[] = [];
  for (const token of commandLine.trim().split(/\s+/)) {
    if (!token) continue;
    // Once macOS `ps -E` enters the trailing environment block, stop scanning argv so
    // an env var on a user dev server can never trigger an internal-process match.
    if (tokens.length > 0 && ENV_ASSIGNMENT.test(token)) break;
    tokens.push(token);
  }
  return tokens;
}

/**
 * True when `commandLine` belongs to an internal AGY / ACP / Rubato bridge process
 * rather than a user-started web server.
 */
export function isInternalAgentProcess(commandLine: string): boolean {
  const argv = extractArgvTokens(commandLine);
  if (argv.length === 0) return false;

  const execBase = basename(argv[0]!).toLowerCase();
  if (INTERNAL_BASENAMES.has(execBase) || execBase.startsWith("language_server_")) {
    return true;
  }

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]!;
    const lower = token.toLowerCase();
    const base = basename(lower);
    if (INTERNAL_SCRIPT_BASENAMES.has(base) || INTERNAL_ARG_TOKENS.has(lower)) {
      return true;
    }
    const prev = argv[i - 1] ?? "";
    // Never treat an argument passed to a CLI option (e.g. `--config /app/rpc-worker.mjs`)
    // as an internal Rubato runtime entry script.
    if (!prev.startsWith("-")) {
      const normalized = lower.replace(/\\/g, "/");
      if (INTERNAL_RUBATO_SCRIPT_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
        return true;
      }
    }
  }

  return false;
}
