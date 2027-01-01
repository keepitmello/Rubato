#!/usr/bin/env node
// Standalone stdio MCP server exposing Rubato's user-facing tools to official `agy`.
// Zero third-party dependencies so `agy` can launch it with plain Node from any checkout.
//
// By default it serves the lead's whole Rubato tool registry (agy-native-tools.mjs) with only
// `tool_search` always loaded. `--legacy-four-tools` serves just the fixed list below:
//   - memory_search : search Rubato project/user memory via `msearch`
//   - webfetch      : fetch a URL as markdown, text, or HTML
//   - browser_agent : run a browser/research task through Aside (`aside exec`)
//   - deep_research : submit a ChatGPT Pro research run through Outpost (`outpost send`)
import { execFile } from "node:child_process";
import { constants, realpathSync, statSync } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { createAgyDaemonClient } from "./agy-mcp-client.mjs";

const execFileAsync = promisify(execFile);

export const SERVER_NAME = "rubato-tools";
export const SERVER_VERSION = "0.1.0";
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_FETCH_BYTES = 5 * 1024 * 1024;
const MAX_TOOL_TEXT_CHARS = 24_000;
const BLOCKED_ASIDE_MODELS = new Set(["openai/gpt-5.6-sol", "cursor/gpt-5.6-sol"]);
const REPO_MSEARCH_MJS = fileURLToPath(new URL("../msearch/msearch.mjs", import.meta.url));

export const TOOLS = Object.freeze([
  {
    name: "memory_search",
    description:
      "Search organized Rubato project and user memory records via msearch (saved memory files, not raw past conversation transcripts). Query in English with short anchors (a component, error, or decision).",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query in English with short anchors.",
        },
        scope: {
          type: "string",
          enum: ["project", "user", "all"],
          description: "project (default), user, or all.",
        },
        cwd: {
          type: "string",
          description: "Optional project directory for project-scoped memory.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "webfetch",
    description: "Fetch a specific HTTP/HTTPS URL and return its content as markdown, plain text, or raw HTML.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The http:// or https:// URL to fetch." },
        format: {
          type: "string",
          enum: ["markdown", "text", "html"],
          description: "Output format (default: markdown).",
        },
        timeout: {
          type: "number",
          description: "Optional timeout in seconds (1..120, default: 30).",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_agent",
    description:
      "Runs browser research or automation on the configured backend: built-in ego by default, or Aside if selected. Request source links, dates, and quotations when collecting evidence. Don't add login or credential restrictions unless the user asked.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The browser or research task." },
        tier: { type: "string", enum: ["main", "light"], description: "Ego pool: 'main' (default) for Research, 'light' for Browser & Computer Use. Aside uses its own models." },
        account: { type: "string", description: "Optional Aside account (e.g. u0, u1)." },
        profile: { type: "string", description: "Optional Aside browser profile ID." },
        host: { type: "string", description: "Optional Aside host ID or name." },
        model: {
          type: "string",
          description:
            "Optional exact provider/model ID. The user's ChatGPT/Codex subscription is `openai-codex/<model>` (e.g. `openai-codex/gpt-6.1-terra`); `openai/...` and bare names are not on this account.",
        },
        effort: {
          type: "string",
          enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultrabrowse"],
          description: "Optional thinking effort.",
        },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "deep_research",
    description:
      "Ask ChatGPT Pro via Outpost (`outpost send`) for deep research, independent judgment, synthesis, or diagnosis.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The research question, context, and constraints." },
        attachments: {
          type: "array",
          items: { type: "string" },
          description: "Optional file paths to package and attach.",
        },
        thread: { type: "string", description: "Optional Outpost thread ID or ChatGPT conversation URL." },
        quality: {
          type: "string",
          enum: ["pro", "xhigh"],
          description: "Outpost quality tier (default: pro).",
        },
        artifact: { type: "boolean", description: "Save a generated ZIP artifact alongside the response." },
        cwd: { type: "string", description: "Optional base directory for relative attachment paths." },
      },
      required: ["question"],
      additionalProperties: false,
    },
  },
]);

function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(text, max = MAX_TOOL_TEXT_CHARS) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n… (truncated ${text.length - max} chars)`;
}

function toolResult(text, isError = false) {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function usableTmpDir(env = process.env, platform = process.platform) {
  const candidates = [
    env?.TMPDIR,
    env?.TEMP,
    env?.TMP,
    tmpdir(),
    ...(platform === "win32" ? [] : ["/tmp"]),
  ].filter((entry) => typeof entry === "string" && entry.trim().length > 0);
  for (const dir of candidates) {
    try {
      if ((await stat(dir)).isDirectory()) return dir;
    } catch { /* try next */ }
  }
  return tmpdir();
}

export async function findExecutable(name, env = process.env, platform = process.platform) {
  const windows = platform === "win32";
  const pathValue = windows
    ? Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATH")?.[1]
    : env.PATH;
  const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;
  const dirs = (pathValue ?? "").split(windows ? ";" : ":").filter((entry) => isAbsolute(entry));
  const home = env.HOME || (windows ? env.USERPROFILE : undefined) || homedir();
  if (windows && name === "aside") {
    const installDir = typeof env.ASIDE_CLI_INSTALL_DIR === "string" ? env.ASIDE_CLI_INSTALL_DIR.trim() : "";
    if (installDir) dirs.push(path.win32.join(installDir, "current"), installDir);
    const localAppData = (typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim())
      ? env.LOCALAPPDATA.trim()
      : (home ? path.win32.join(home, "AppData", "Local") : "");
    if (localAppData) dirs.push(path.win32.join(localAppData, "Aside", "CLI", "current"), path.win32.join(localAppData, "Aside", "CLI"));
  }
  if (home) dirs.push(path.join(home, ".local", "bin"));
  if (!windows) dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  const names = windows ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of [...new Set(dirs)]) {
    for (const candidateName of names) {
      const candidate = (windows ? path.win32 : path.posix).join(dir, candidateName);
      try {
        await access(candidate, windows ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch { /* next */ }
    }
  }
  return null;
}

function decodeHtmlEntities(text) {
  const named = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
  };
  return text.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, (entity) => {
    const lower = entity.toLowerCase();
    if (named[lower]) return named[lower];
    if (lower.startsWith("&#x")) {
      const code = Number.parseInt(lower.slice(3, -1), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    if (lower.startsWith("&#")) {
      const code = Number.parseInt(lower.slice(2, -1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return entity;
  });
}

export function htmlToReadable(html, format = "markdown") {
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "");

  if (format === "markdown") {
    text = text
      .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, body) => `\n\n${"#".repeat(Number(level))} ${body.trim()}\n\n`)
      .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, body) => `[${body.trim()}](${href})`)
      .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, body) => `\n- ${body.trim()}`)
      .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, body) => `\n\n\`\`\`\n${body}\n\`\`\`\n\n`)
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, body) => `\`${body}\``);
  }

  text = text
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|header|footer|main|aside|tr|blockquote|ul|ol|table)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function runMemorySearch(args, deps) {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) return toolResult("memory_search: query is required", true);
  const scope = args.scope === "user" || args.scope === "all" ? args.scope : "project";
  const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : deps.cwd();
  const flag = scope === "user" ? ["-u"] : scope === "all" ? ["-a"] : [];

  const envCli = deps.env.RUBATO_MSEARCH_CLI?.trim();
  let command = envCli || (await deps.findExecutable("msearch", deps.env));
  let cliArgs = [...flag, "--", query];
  let childEnv = { ...deps.env, PYTHONUTF8: "1" };
  let useShell = false;

  if (command && /\.mjs$/i.test(command)) {
    cliArgs = [command, ...cliArgs];
    command = process.execPath;
    if (process.versions?.electron) childEnv.ELECTRON_RUN_AS_NODE = "1";
  } else if (command && !/\.(exe|cmd|bat|com|ps1)$/i.test(command)) {
    try {
      await access(`${command}.mjs`, constants.R_OK);
      cliArgs = [`${command}.mjs`, ...cliArgs];
      command = process.execPath;
      if (process.versions?.electron) childEnv.ELECTRON_RUN_AS_NODE = "1";
    } catch { /* fall through */ }
  } else if (process.platform === "win32" && command && /\.(cmd|bat)$/i.test(command)) {
    useShell = true;
  }

  if (!command) {
    try {
      await access(REPO_MSEARCH_MJS, constants.R_OK);
      command = process.execPath;
      cliArgs = [REPO_MSEARCH_MJS, ...cliArgs];
      if (process.versions?.electron) childEnv.ELECTRON_RUN_AS_NODE = "1";
    } catch {
      return toolResult("memory_search: msearch CLI is not installed on PATH or ~/.local/bin.", true);
    }
  }

  try {
    const { stdout, stderr } = await deps.execFile(command, cliArgs, {
      cwd,
      env: childEnv,
      timeout: 120_000,
      maxBuffer: MAX_OUTPUT_BYTES,
      encoding: "utf8",
      windowsHide: true,
      ...(useShell ? { shell: true } : {}),
    });
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
    return toolResult(combined ? truncate(combined) : "NO RELEVANT MEMORY");
  } catch (error) {
    const output = [error.stdout?.trim?.(), error.stderr?.trim?.()].filter(Boolean).join("\n");
    return toolResult(
      truncate([`memory_search failed: ${error.message}`, output].filter(Boolean).join("\n")),
      true,
    );
  }
}

async function runWebfetch(args, deps) {
  const url = typeof args.url === "string" ? args.url.trim() : "";
  if (!/^https?:\/\//i.test(url)) return toolResult("webfetch: URL must start with http:// or https://", true);
  try { new URL(url); } catch { return toolResult(`webfetch: invalid URL: ${url}`, true); }
  const format = args.format === "text" || args.format === "html" ? args.format : "markdown";
  const timeoutSec = Number.isFinite(args.timeout) && args.timeout > 0 ? Math.min(Math.ceil(args.timeout), 120) : 30;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${timeoutSec}s`)), timeoutSec * 1000);
  try {
    const response = await deps.fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        accept: format === "html" ? "text/html, */*;q=0.1" : "text/markdown, text/plain;q=0.9, text/html;q=0.8, */*;q=0.1",
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      },
    });
    if (!response.ok) return toolResult(`webfetch: HTTP ${response.status} ${response.statusText}`, true);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_FETCH_BYTES) {
      return toolResult(`webfetch: response exceeded ${MAX_FETCH_BYTES} bytes`, true);
    }
    const raw = buffer.toString("utf8");
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (format === "html" || (!contentType.includes("html") && !raw.trimStart().startsWith("<"))) {
      return toolResult(truncate(raw));
    }
    return toolResult(truncate(htmlToReadable(raw, format)));
  } catch (error) {
    return toolResult(`webfetch failed: ${error.message}`, true);
  } finally {
    clearTimeout(timer);
  }
}

async function runBrowserAgent(args, deps) {
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt) return toolResult("browser_agent: prompt is required", true);
  const readSettings = deps.readBrowserAgentSettings
    ?? (await import("../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs")).readBrowserAgentSettings;
  const settings = readSettings({ env: deps.env });
  const backend = settings.effectiveBackend === "aside" ? "aside" : "ego";
  const notifyMirror = deps.notifyBrowserMirror
    ?? (await import("./src/device-client.mjs")).notifyBrowserMirror;
  const opt = (name, value) => (typeof value === "string" && value.trim() ? [`--${name}=${value.trim()}`] : []);
  const mirrorId = randomUUID();
  const ownerSessionId = typeof deps.env?.T3CODE_THREAD_ID === "string" && deps.env.T3CODE_THREAD_ID.trim()
    ? deps.env.T3CODE_THREAD_ID.trim()
    : null;
  const asideTitle = `Rubato-${mirrorId}`;
  let inlineDir = null;
  const mirrorBase = { id: mirrorId, backend, prompt };
  if (ownerSessionId) {
    try {
      const home = await realpath(deps.env?.HOME || deps.env?.USERPROFILE || homedir());
      const rawDir = path.join(home, ".rubato", "research", "inline", mirrorId);
      await mkdir(rawDir, { recursive: true, mode: 0o700 });
      inlineDir = await realpath(rawDir);
      const jobRecord = {
        id: mirrorId,
        dir: inlineDir,
        pid: process.pid,
        name: "browser_agent",
        backend,
        ...(backend === "aside"
          ? {
              asideTitle,
              target: [...opt("account", args.account), ...opt("host", args.host)],
              ...(typeof args.profile === "string" && args.profile.trim() ? { asideProfile: args.profile.trim() } : {}),
            }
          : {}),
      };
      await writeFile(path.join(inlineDir, "job.json"), JSON.stringify(jobRecord), { mode: 0o600 });
      mirrorBase.ownerSessionId = ownerSessionId;
      mirrorBase.workerDir = inlineDir;
      mirrorBase.workerPid = process.pid;
    } catch {
      inlineDir = null;
    }
  }

  if (backend === "ego") {
    const runDir = await mkdtemp(path.join(await usableTmpDir(deps.env), "rubato-agy-ego-"));
    const promptFile = path.join(runDir, "prompt.md");
    await writeFile(promptFile, prompt, { mode: 0o600 });
    void notifyMirror("session-start", mirrorBase);
    let status = "failed";
    let errorMessage;
    try {
      const { EGO_BROWSER_RUNNER } = await import("../pi-runtime/features/media-tools/src/research/jobs.mjs");
      const cliArgs = [
        EGO_BROWSER_RUNNER,
        "--prompt-file",
        promptFile,
        ...opt("tier", args.tier),
        ...opt("model", args.model),
        ...opt("effort", args.effort),
      ];
      const { stdout, stderr } = await deps.execFile(process.execPath, cliArgs, {
        cwd: deps.cwd(),
        env: deps.env,
        // The worker owns its timeout and must finish app cleanup before this
        // outer process deadline (which terminates the runner on Windows).
        timeout: 47 * 60_000,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: "utf8",
      });
      let parsed;
      try { parsed = JSON.parse(stdout.trim()); } catch { parsed = null; }
      if (parsed && typeof parsed === "object" && parsed.ok === true && typeof parsed.answer === "string" && parsed.answer.trim()) {
        status = "completed";
        return toolResult(truncate(parsed.answer));
      }
      errorMessage = parsed?.error || stderr.trim() || "ego browser worker did not return a final answer.";
      return toolResult(truncate(`browser_agent (ego) failed: ${errorMessage}`), true);
    } catch (error) {
      errorMessage = error.message;
      const output = [error.stdout?.trim?.(), error.stderr?.trim?.()].filter(Boolean).join("\n");
      return toolResult(truncate([`browser_agent (ego) failed: ${error.message}`, output].filter(Boolean).join("\n")), true);
    } finally {
      void notifyMirror("session-stop", { id: mirrorId, status, error: errorMessage });
      await rm(runDir, { recursive: true, force: true }).catch(() => {});
      if (inlineDir) await rm(inlineDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (typeof args.model === "string" && BLOCKED_ASIDE_MODELS.has(args.model)) {
    if (inlineDir) await rm(inlineDir, { recursive: true, force: true }).catch(() => {});
    return toolResult("browser_agent: that model is not available on the configured Aside account.", true);
  }
  const aside = await deps.findExecutable("aside", deps.env);
  if (!aside) {
    if (inlineDir) await rm(inlineDir, { recursive: true, force: true }).catch(() => {});
    return toolResult("browser_agent: `aside` CLI was not found on PATH, ~/.local/bin, or %LOCALAPPDATA%\\Aside\\CLI\\current.", true);
  }

  const cliArgs = [
    "exec",
    "--json",
    "--timeout=45m",
    ...(inlineDir ? [`--title=${asideTitle}`] : []),
    ...opt("account", args.account),
    ...opt("host", args.host),
    ...opt("profile", args.profile),
    ...opt("effort", args.effort),
    ...opt("model", args.model),
    "--",
    prompt,
  ];
  void notifyMirror("session-start", { ...mirrorBase, snapshotTabs: true });
  let status = "failed";
  let asideSessionId;
  let errorMessage;
  try {
    const { stdout, stderr } = await deps.execFile(aside, cliArgs, {
      cwd: deps.cwd(),
      env: deps.env,
      timeout: 46 * 60_000,
      maxBuffer: MAX_OUTPUT_BYTES,
      encoding: "utf8",
    });
    let parsed;
    try { parsed = JSON.parse(stdout.trim()); } catch { parsed = null; }
    if (parsed && typeof parsed === "object") {
      const answer = typeof parsed.answer === "string" ? parsed.answer : typeof parsed.result === "string" ? parsed.result : "";
      if (typeof parsed.sessionId === "string") asideSessionId = parsed.sessionId;
      const session = asideSessionId ? `Aside session: ${asideSessionId}\n\n` : "";
      if (answer) {
        status = "completed";
        return toolResult(truncate(`${session}${answer}`));
      }
    }
    status = "completed";
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
    return toolResult(truncate(combined || "browser_agent completed with empty output."));
  } catch (error) {
    errorMessage = error.message;
    const output = [error.stdout?.trim?.(), error.stderr?.trim?.()].filter(Boolean).join("\n");
    return toolResult(truncate([`browser_agent failed: ${error.message}`, output].filter(Boolean).join("\n")), true);
  } finally {
    void notifyMirror("session-stop", { id: mirrorId, status, asideSessionId, error: errorMessage });
    if (inlineDir) await rm(inlineDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runDeepResearch(args, deps) {
  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (!question) return toolResult("deep_research: question is required", true);
  const outpost = await deps.findExecutable("outpost", deps.env);
  if (!outpost) return toolResult("deep_research: `outpost` CLI was not found on PATH or ~/.local/bin.", true);

  const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : deps.cwd();
  const quality = args.quality === "xhigh" ? "xhigh" : "pro";
  const runDir = await mkdtemp(path.join(await usableTmpDir(deps.env), "rubato-agy-outpost-"));
  const packet = path.join(runDir, "packet.md");
  const subject = Array.from(question.split(/\r?\n/, 1)[0].replace(/^#+\s*/, "").trim()).slice(0, 100).join("") || "Research question";
  await writeFile(packet, `# ${subject}\n\n${question}\n`, { mode: 0o600 });

  const attachArgs = [];
  const rawAttachments = Array.isArray(args.attachments) ? args.attachments.filter((item) => typeof item === "string" && item.trim()) : [];
  if (rawAttachments.length > 0) {
    const resolved = [];
    for (const item of rawAttachments) {
      const full = await realpath(path.resolve(cwd, item));
      const info = await stat(full);
      if (!info.isFile()) return toolResult(`deep_research: not a regular file: ${item}`, true);
      resolved.push(full);
    }
    const archive = path.join(runDir, "evidence.zip");
    if (resolved.length === 1 && /\.zip$/i.test(resolved[0])) {
      await copyFile(resolved[0], archive);
    } else {
      const staging = path.join(runDir, "evidence-input");
      await mkdir(staging, { mode: 0o700 });
      const names = [];
      for (const [index, source] of resolved.entries()) {
        const name = `${index + 1}-${path.basename(source)}`;
        await copyFile(source, path.join(staging, name));
        names.push(name);
      }
      try {
        await deps.execFile("zip", ["-q", archive, "--", ...names], { cwd: staging, timeout: 60_000 });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    attachArgs.push(`--attach=${archive}`);
  }

  const cliArgs = [
    "send",
    `--quality=${quality}`,
    `--run=${runDir}`,
    ...(typeof args.thread === "string" && args.thread.trim() ? [`--to=${args.thread.trim()}`] : []),
    ...(args.artifact ? [`--artifact=${path.join(runDir, "artifact.zip")}`] : []),
    ...attachArgs,
    "--",
    packet,
  ];
  const env = { ...deps.env };
  delete env.OUTPOST_FORCE;

  try {
    const { stdout, stderr } = await deps.execFile(outpost, cliArgs, {
      cwd,
      env,
      timeout: 45 * 60_000,
      maxBuffer: MAX_OUTPUT_BYTES,
      encoding: "utf8",
    });
    const responsePath = path.join(runDir, "response.md");
    let responseBody = "";
    try { responseBody = await readFile(responsePath, "utf8"); } catch { /* fall back to stdout */ }
    const receiptPath = path.join(runDir, "receipt.json");
    const header = `Run dir: ${runDir}\nReceipt: ${receiptPath}`;
    const body = responseBody.trim() || [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
    return toolResult(truncate(`${header}\n\n${body}`));
  } catch (error) {
    const output = [error.stdout?.trim?.(), error.stderr?.trim?.()].filter(Boolean).join("\n");
    return toolResult(
      truncate([`deep_research failed (run dir: ${runDir}): ${error.message}`, output].filter(Boolean).join("\n")),
      true,
    );
  }
}

export async function runTool(name, args = {}, overrides = {}) {
  const deps = {
    env: process.env,
    cwd: () => process.cwd(),
    execFile: execFileAsync,
    fetch: globalThis.fetch,
    findExecutable,
    ...overrides,
  };
  if (name === "memory_search") return runMemorySearch(args, deps);
  if (name === "webfetch") return runWebfetch(args, deps);
  if (name === "browser_agent") return runBrowserAgent(args, deps);
  if (name === "deep_research") return runDeepResearch(args, deps);
  return toolResult(`Unknown ${SERVER_NAME} tool: ${name}`, true);
}

function successResponse(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function errorResponse(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handleMcpRequest(input, overrides = {}) {
  if (!isPlainRecord(input)) return errorResponse(null, -32600, "Invalid Request");
  const id = typeof input.id === "string" || typeof input.id === "number" ? input.id : null;
  const method = typeof input.method === "string" ? input.method : null;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return undefined;
  }
  if (method === "ping") return successResponse(id, {});
  if (method === "initialize") {
    const requestedVersion = isPlainRecord(input.params) && typeof input.params.protocolVersion === "string"
      ? input.params.protocolVersion
      : DEFAULT_PROTOCOL_VERSION;
    return successResponse(id, {
      protocolVersion: requestedVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    });
  }
  if (method === "tools/list") return successResponse(id, { tools: await overrides.sessionTools?.list() ?? TOOLS });
  if (method === "tools/call") {
    const params = isPlainRecord(input.params) ? input.params : {};
    const name = typeof params.name === "string" ? params.name : "";
    if (overrides.sessionTools) {
      return successResponse(id, await overrides.sessionTools.call(name, params.arguments, { signal: overrides.signal }));
    }
    const args = isPlainRecord(params.arguments) ? params.arguments : {};
    return successResponse(id, await runTool(name, args, overrides));
  }
  if (id === null) return undefined;
  return errorResponse(id, -32601, `Method not found: ${method ?? "(missing)"}`);
}

function writeResponse(output, response, mode) {
  const body = JSON.stringify(response);
  const payload = mode === "framed"
    ? `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`
    : `${body}\n`;
  if (typeof output.once === "function" || output.write.length >= 2) {
    return new Promise((resolve) => {
      output.write(payload, () => resolve());
    });
  }
  output.write(payload);
  return Promise.resolve();
}

export async function runStdioServer(input = process.stdin, output = process.stdout, overrides = {}, handleRequest = handleMcpRequest) {
  let buffer = Buffer.alloc(0);
  const HEADER_SEP = Buffer.from("\r\n\r\n");
  let clientForms = false;
  let mode = "line";
  let nextOutgoing = 0;
  let initDone = Promise.resolve();
  const inFlight = new Set();
  let disconnected = false;
  const pending = new Map();
  const running = new Map();
  overrides.elicit = (message, requestedSchema, signal) => {
    if (!clientForms || disconnected || signal?.aborted) return Promise.resolve(undefined);
    const id = `rubato-form-${++nextOutgoing}`;
    return new Promise(resolve => {
      const finish = value => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        resolve(value);
      };
      const cancel = () => {
        if (!disconnected && pending.has(id))
          writeResponse(output, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } }, mode);
        finish(undefined);
      };
      const timer = setTimeout(cancel, 120_000);
      pending.set(id, finish);
      signal?.addEventListener("abort", cancel, { once: true });
      writeResponse(output, { jsonrpc: "2.0", id, method: "elicitation/create",
        params: { mode: "form", message, requestedSchema } }, mode);
    });
  };

  const nextFrame = () => {
    if (buffer.length === 0) return null;
    if (/^Content-Length:/i.test(buffer.subarray(0, 32).toString("utf8"))) {
      const sep = buffer.indexOf(HEADER_SEP);
      if (sep === -1) return null;
      const headers = buffer.subarray(0, sep).toString("utf8");
      const match = /^Content-Length:\s*(\d+)/im.exec(headers);
      if (!match) {
        buffer = buffer.subarray(sep + HEADER_SEP.length);
        return { mode: "framed", parseError: "Missing Content-Length" };
      }
      const length = Number(match[1]);
      const start = sep + HEADER_SEP.length;
      if (buffer.length < start + length) return null;
      const raw = buffer.subarray(start, start + length).toString("utf8");
      buffer = buffer.subarray(start + length);
      try { return { mode: "framed", payload: JSON.parse(raw) }; }
      catch { return { mode: "framed", parseError: "Parse error" }; }
    }
    const nl = buffer.indexOf(0x0a);
    if (nl === -1) return null;
    const line = buffer.subarray(0, nl).toString("utf8").replace(/\r$/, "").trim();
    buffer = buffer.subarray(nl + 1);
    if (!line) return { skip: true };
    try { return { mode: "line", payload: JSON.parse(line) }; }
    catch { return { mode: "line", parseError: "Parse error" }; }
  };

  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    while (true) {
      const frame = nextFrame();
      if (!frame) break;
      if (frame.skip) continue;
      if (frame.parseError) {
        writeResponse(output, errorResponse(null, -32700, frame.parseError), frame.mode);
        continue;
      }
      const payload = frame.payload;
      if (payload?.method === "initialize") {
        const options = payload.params?.capabilities?.elicitation;
        clientForms = isPlainRecord(options) && (isPlainRecord(options.form) || !Object.keys(options).length);
        mode = frame.mode;
        overrides.onInitialize?.();
      }
      if (payload?.method === "notifications/cancelled") {
        running.get(payload.params?.requestId)?.abort();
        pending.get(payload.params?.requestId)?.();
        continue;
      }
      if (isPlainRecord(payload) && !payload.method && ("result" in payload || "error" in payload)) {
        pending.get(payload.id)?.(payload.result);
        continue;
      }
      const isTool = payload?.method === "tools/call";
      const call = isTool ? new AbortController() : undefined;
      if (call) running.set(payload?.id, call);
      const isInit = payload?.method === "initialize";
      const waitForInit = initDone;
      const task = (async () => {
        try {
          if (!isInit) await waitForInit;
          if (call?.signal.aborted) return;
          const response = await handleRequest(payload, { ...overrides, signal: call?.signal });
          if (response !== undefined && !call?.signal.aborted) {
            await writeResponse(output, response, frame.mode);
            if (payload?.method === "tools/list" && !response?.error) {
              overrides.onToolsListed?.();
            }
          }
        } catch (error) {
          if (!call?.signal.aborted) await writeResponse(output, errorResponse(payload?.id ?? null, -32603, error.message), frame.mode);
        } finally {
          if (call) running.delete(payload?.id);
        }
      })();
      if (isInit) initDone = task;
      inFlight.add(task);
      task.finally(() => inFlight.delete(task));
    }
  }
  disconnected = true;
  for (const finish of pending.values()) finish(undefined);
  // A client may close stdin and still read the answers, so the running tools finish. Once the
  // client itself is gone (`overrides.clientGone`) no answer can reach it: stop them, and give one
  // that ignores the signal a bounded time before the caller closes the runtime under it.
  const settled = Promise.allSettled([...inFlight]).then(() => true);
  if (typeof overrides.clientGone !== "function") { await settled; return; }
  let watch, grace;
  const gone = new Promise(resolve => {
    const check = () => { if (overrides.clientGone()) resolve(false); };
    watch = setInterval(check, CLIENT_CHECK_MS);
    watch.unref?.();
    check();
  });
  const finished = await Promise.race([settled, gone]).finally(() => clearInterval(watch));
  if (finished) return;
  for (const call of running.values()) call.abort(new Error("MCP client disconnected"));
  await Promise.race([settled, new Promise(resolve => { grace = setTimeout(resolve, DISCONNECT_GRACE_MS); grace.unref?.(); })])
    .finally(() => clearTimeout(grace));
}
export const DISCONNECT_GRACE_MS = 5000;
const CLIENT_CHECK_MS = 250;

/** Whether the process that started this one (the MCP client) has gone: this one was orphaned. */
export function parentGone(parent = process.ppid) {
  return () => {
    if (process.ppid !== parent) return true;
    try { process.kill(parent, 0); return false; } catch (error) { return error?.code !== "EPERM"; }
  };
}

// Compare real paths: launched through a symlinked checkout, argv[1] keeps the link while
// import.meta.url is resolved, and a plain comparison would exit without serving anything.
const realOrSelf = file => { try { return realpathSync(file); } catch { return path.resolve(file); } };
const isMain = process.argv[1] && realOrSelf(process.argv[1]) === realOrSelf(fileURLToPath(import.meta.url));

// Gemini.app starts a fresh server for each tools/list and gives up after 25 seconds, while a cold
// Rubato runtime can take longer when another of its servers is still running. Answer from the
// last good list when the live one is slow; tools/call still checks the live registry.
export const TOOL_LIST_CACHE_PATH = path.join(homedir(), ".rubato", "cache", "rubato-tools-list.json");
/**
 * A client without AGY's approval channel or a child wake gets `background_wait` on top
 * (agy-native-tools.mjs), so the two kinds of client keep separate lists: one kind's list read
 * by the other would change its tool prefix after a slow cold start.
 */
export function toolListCachePath(env = process.env) {
  const pushes = Boolean(env.RUBATO_AGY_APPROVAL_URL || env.RUBATO_AGY_CHILD_WAKE_URL);
  return pushes ? TOOL_LIST_CACHE_PATH : TOOL_LIST_CACHE_PATH.replace(/\.json$/, ".mailbox.json");
}
// A list saved by other code is wrong, and Gemini often kills the server before a live list can
// replace it, so the cache only counts for the same server files and Rubato binary.
export function defaultCacheStamp() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [
    fileURLToPath(import.meta.url),
    path.join(here, "agy-native-tools.mjs"),
    path.join(here, "agy-mcp-daemon.mjs"),
    path.join(here, "agy-mcp-client.mjs"),
    path.join(here, "../pi-runtime/features/parity-gaps/slim.mjs"),
    process.execPath,
  ]
    .map(file => { try { return `${file}:${statSync(file).mtimeMs}`; } catch { return `${file}:missing`; } })
    .join("|");
}
export async function listToolsWithCache(loadList, { cachePath = TOOL_LIST_CACHE_PATH, waitMs = 3000, stamp = defaultCacheStamp() } = {}) {
  const live = Promise.resolve().then(loadList).then(async tools => {
    try {
      await mkdir(path.dirname(cachePath), { recursive: true });
      const temp = `${cachePath}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify({ stamp, tools }));
      await rename(temp, cachePath);
    } catch { /* the cache is only a fallback */ }
    return tools;
  });
  let timer;
  const slow = new Promise(resolve => { timer = setTimeout(() => resolve(SLOW), waitMs); });
  const first = await Promise.race([live, slow]).finally(() => clearTimeout(timer));
  if (first !== SLOW) return first;
  try {
    const cached = JSON.parse(await readFile(cachePath, "utf8"));
    if (cached?.stamp === stamp && Array.isArray(cached.tools) && cached.tools.length) {
      live.catch(() => {});
      return cached.tools;
    }
  } catch { /* no usable cache: wait for the live list */ }
  return await live;
}
const SLOW = Symbol("slow");

if (isMain) {
  const writeProtocol = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr);
  const overrides = { clientGone: parentGone() };
  let opened;
  if (!process.argv.includes("--legacy-four-tools")) {
    // Start lazily after MCP initialize so a cold Rubato runtime cannot time out the handshake.
    const url = process.env.RUBATO_AGY_APPROVAL_URL;
    const token = process.env.RUBATO_AGY_APPROVAL_TOKEN;
    const readyUrl = process.env.RUBATO_AGY_MCP_READY_URL
      || (url && /^http:\/\/127\.0\.0\.1:\d+\/form$/.test(url) ? new URL("/mcp-ready", url).href : undefined);
    const readyToken = process.env.RUBATO_AGY_MCP_READY_TOKEN || token;
    const notifyReady = () => {
      if (!readyUrl || !readyToken || !/^http:\/\/127\.0\.0\.1:\d+\/mcp-ready$/.test(readyUrl)) return;
      fetch(readyUrl, {
        method: "POST",
        redirect: "error",
        headers: { authorization: readyToken },
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    };
    const useInProcess = process.env.RUBATO_AGY_MCP_DAEMON === "0" || process.argv.includes("--in-process");
    const hasApprovalUrl = Boolean(url && token && /^http:\/\/127\.0\.0\.1:\d+\/form$/.test(url));
    const makeDirectElicit = () => (hasApprovalUrl
      ? async (message, requestedSchema, signal) => {
          const response = await fetch(url, { method: "POST", redirect: "error", signal,
            headers: { authorization: token, "content-type": "application/json" },
            body: JSON.stringify({ message, requestedSchema }) }).catch(() => undefined);
          return response?.ok ? await response.json() : undefined;
        }
      : (message, requestedSchema, signal) => overrides.elicit?.(message, requestedSchema, signal));
    const openInProcess = () => import("./agy-native-tools.mjs").then(({ openAgyNativeTools }) =>
      openAgyNativeTools({ elicit: makeDirectElicit() }));
    const openBackend = async () => {
      if (useInProcess) return await openInProcess();
      const client = createAgyDaemonClient({
        cwd: process.cwd(),
        env: process.env,
        hasClientElicit: !hasApprovalUrl,
        elicit: (message, requestedSchema, signal) => overrides.elicit?.(message, requestedSchema, signal),
      });
      try {
        await client.connect();
        return client;
      } catch (error) {
        await client.close().catch(() => {});
        process.stderr.write(`${SERVER_NAME}: shared daemon unavailable (${error?.message ?? error}); falling back to in-process runtime\n`);
        return await openInProcess();
      }
    };
    const native = () => opened ??= openBackend().catch((error) => {
      opened = undefined;
      throw error;
    });
    overrides.onInitialize = () => { native().catch(() => {}); };
    overrides.onToolsListed = notifyReady;
    // Team member sessions expose team_send/team_task_* instead of lead tools, so bypass the lead tool cache.
    overrides.sessionTools = { list: () => process.env.RUBATO_TASK_MEMBER
        ? native().then((tools) => tools.list())
        : listToolsWithCache(async () => (await native()).list(), { cachePath: toolListCachePath() }),
      call: async (name, args, options) => (await native()).call(name, args, options) };
    // Pre-warm the Rubato runtime on the next tick so startup overlaps with AGY's handshake
    // without blocking stdin parsing of `initialize`.
    setImmediate(() => { native().catch(() => {}); });
  }
  runStdioServer(process.stdin, { write: (chunk, cb) => (cb ? writeProtocol(chunk, cb) : writeProtocol(chunk)) }, overrides).catch((error) => {
    process.stderr.write(`${SERVER_NAME}: ${error?.stack ?? error}\n`);
    process.exitCode = 1;
  }).finally(async () => { if (opened) await (await opened.catch(() => undefined))?.close(); })
    .catch(error => { process.stderr.write(`${SERVER_NAME}: ${error.message}\n`); process.exitCode = 1; });
}
