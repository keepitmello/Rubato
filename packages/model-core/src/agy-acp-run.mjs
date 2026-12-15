import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  agyAccountRawLabel,
  agyInstanceProfile,
  eligibleAgyInstances,
  isIsolatedAgyInstance,
  parseAgySettings,
  primaryAgyInstance,
} from "./agy-accounts.mjs";

const MINIMAL_ENV_KEYS = new Set([
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "PATHEXT",
  "COMSPEC",
  "HOMEDRIVE",
  "HOMEPATH",
  "PROGRAMDATA",
]);

const ISOLATED_AGY_TOKEN_ENV = Object.freeze({
  AGY_ACP_FORCE_FILE_STORAGE: "1",
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
  SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
});

export function isAgyModelId(model) {
  return typeof model === "string" && model.trim().toLowerCase().startsWith("agy/");
}

export function parseAgyModelId(model) {
  const parts = String(model ?? "").trim().split("/").filter(Boolean);
  if (parts.length >= 3 && parts[0].toLowerCase() === "agy") {
    return { account: parts[1], modelSlug: parts.slice(2).join("/") };
  }
  if (parts.length === 2 && parts[0].toLowerCase() === "agy") {
    return { modelSlug: parts[1] };
  }
  return { modelSlug: "" };
}

function cleanAgyEnv(env, home) {
  const out = { HOME: home };
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value !== undefined && MINIMAL_ENV_KEYS.has(key.toUpperCase()) && key.toUpperCase() !== "HOME") {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Resolves an `agy/<model>` or `agy/<account>/<model>` identifier against the user's configured
 * T3 Antigravity instances so isolated profiles keep their own OAuth file storage and never touch
 * the shared OS keyring.
 */
export function resolveAgyTarget(model, env = process.env, platform = process.platform) {
  const parsed = parseAgyModelId(model);
  const modelSlug = parsed.modelSlug;
  if (!modelSlug) throw new Error(`Invalid AGY model id: ${model}`);

  const home = env?.HOME || (platform === "win32" ? env?.USERPROFILE : undefined) || homedir();
  const stateDir =
    env?.RUBATO_T3_STATE_DIR?.trim()
    || path.join(env?.RUBATO_T3_HOME?.trim() || env?.T3CODE_HOME?.trim() || path.join(home, ".rubato", "t3-home"), "userdata");
  const settingsPath = path.join(stateDir, "settings.json");

  let selected;
  if (existsSync(settingsPath)) {
    const settings = parseAgySettings(readFileSync(settingsPath, "utf8"));
    const account = parsed.account?.trim();
    const targetAccount = account?.toLowerCase();
    if (!targetAccount || targetAccount === "main" || targetAccount === "default") {
      selected = primaryAgyInstance(settings);
    } else {
      const eligible = eligibleAgyInstances(settings.providerInstances);
      // Account-qualified jobs must not silently run under the primary login.
      selected = eligible.find(([id]) => id === account)
        ?? eligible.find(([id]) => id.toLowerCase() === targetAccount)
        ?? eligible.find(([id, instance]) =>
          agyAccountRawLabel(id, instance, settings.rubatoAccountNames).trim().toLowerCase() === targetAccount,
        );
    }
  }

  if (!selected) {
    throw new Error(`No eligible AGY account configured for ${model} in ${settingsPath}`);
  }
  const [instanceId, instance] = selected;
  const binaryPath = env?.RUBATO_AGY_BINARY?.trim() || String(instance?.config?.binaryPath ?? "");
  if (!binaryPath) throw new Error(`AGY account ${instanceId} has no binaryPath configured`);

  const isolated = isIsolatedAgyInstance(instance);
  const profileArgs = isolated
    ? ["--gemini-dir", agyInstanceProfile(instanceId, instance, stateDir, home), "--app-data-dir", "antigravity-acp"]
    : [];
  const baseEnv = cleanAgyEnv(env, home);
  const finalEnv = isolated ? { ...baseEnv, ...ISOLATED_AGY_TOKEN_ENV } : baseEnv;

  return { binaryPath, modelSlug, profileArgs, env: finalEnv, isolated };
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function findConfigOption(options, match) {
  if (!Array.isArray(options)) return undefined;
  return options.find((opt) => isRecord(opt) && match(opt));
}

function extractChunkText(update) {
  if (update.sessionUpdate !== "agent_message_chunk") return "";
  const content = update.content;
  if (isRecord(content) && content.type === "text" && typeof content.text === "string") {
    return content.text;
  }
  return "";
}

function uniquePaths(dirs) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs ?? []) {
    if (typeof dir !== "string" || !dir.trim()) continue;
    const resolved = path.resolve(dir.trim());
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
  }
  return out;
}

/**
 * Runs a single turn over `agy acp` stdio JSON-RPC.
 * - `tools: false` (default): strictly tool-free one-shot turn; all tool permissions are rejected.
 * - `tools: true`: autonomous tool-enabled turn (dreams, read-only guide) with `--dangerously-skip-permissions`
 *   and optional `--add-dir` / `extraEnv`.
 */
export async function runAgyAcpTurn({
  model,
  thinking,
  systemPrompt = "",
  message,
  cwd,
  env = process.env,
  extraEnv,
  addDirs = [],
  tools = false,
  logPath,
  timeoutMs = 120_000,
  clientName = "rubato-acp",
  signal,
  onSpawn,
  spawnProcess = spawn,
}) {
  const log = logPath ? createWriteStream(logPath, { flags: "w" }) : null;
  const writeLog = (chunk) => {
    if (log && !log.writableEnded) log.write(chunk);
  };
  const closeAndReturn = (result) => new Promise((resolve) => {
    if (!log) { resolve(result); return; }
    log.end(() => resolve(result));
  });

  if (signal?.aborted) {
    writeLog("[agy-acp] aborted before start\n");
    return closeAndReturn({ code: null, stdout: "", stderr: "", error: "Aborted" });
  }

  let target;
  try {
    target = resolveAgyTarget(model, env);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeLog(`[agy-acp] ${msg}\n`);
    return closeAndReturn({ code: 1, stdout: "", stderr: msg, error: msg });
  }

  const effectiveCwd = (typeof cwd === "string" && cwd.trim()) ? cwd : target.env.HOME;
  const dirs = tools ? uniquePaths([effectiveCwd, ...addDirs]) : [];
  const args = [
    "acp",
    "--include-default-customizations=false",
    ...(tools ? ["--dangerously-skip-permissions", ...dirs.flatMap((dir) => ["--add-dir", dir])] : []),
    ...target.profileArgs,
  ];
  const childEnv = { ...target.env };
  if (extraEnv && typeof extraEnv === "object") {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (typeof value === "string") childEnv[key] = value;
    }
  }
  childEnv.HOME = target.env.HOME;
  if (target.isolated) Object.assign(childEnv, ISOLATED_AGY_TOKEN_ENV);

  return await new Promise((resolve) => {
    let child;
    try {
      child = spawnProcess(target.binaryPath, args, {
        cwd: effectiveCwd,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      writeLog(`[agy-acp] spawn error: ${msg}\n`);
      void closeAndReturn({ code: 1, stdout: "", stderr: msg, error: msg }).then(resolve);
      return;
    }

    try { onSpawn?.(child); } catch { /* ignore */ }

    let finished = false;
    let nextId = 1;
    let lineBuf = "";
    let collected = "";
    let stderrText = "";
    const pending = new Map();

    const finish = (code, stdout, error = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      for (const [, waiter] of pending) waiter.reject(new Error("agy acp exited"));
      pending.clear();
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      if (log && collected && !collected.endsWith("\n")) writeLog("\n");
      void closeAndReturn({ code, stdout, stderr: stderrText, error }).then(resolve);
    };

    const onAbort = () => {
      writeLog("[agy-acp] aborted\n");
      finish(null, collected, "Aborted");
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      const msg = `timed out after ${timeoutMs}ms`;
      writeLog(`[agy-acp] ${msg}\n`);
      finish(124, collected, msg);
    }, timeoutMs);
    timer.unref?.();

    const send = (payload) => {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      }
    };

    const request = (method, params) => new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { resolve: res, reject: rej });
      send({ jsonrpc: "2.0", id, method, params });
    });

    child.stderr?.on("data", (chunk) => {
      const str = chunk.toString("utf8");
      stderrText += str;
      writeLog(chunk);
    });

    child.on("error", (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      writeLog(`[agy-acp] spawn error: ${msg}\n`);
      finish(1, "", msg);
    });

    child.on("close", (code) => {
      if (!finished) {
        const msg = stderrText.trim() || `closed early with code ${code}`;
        writeLog(`[agy-acp] closed early with code ${code}\n`);
        finish(code ?? 1, collected, msg);
      }
    });

    child.stdout?.on("data", (chunk) => {
      lineBuf += chunk.toString("utf8");
      let idx = lineBuf.indexOf("\n");
      while (idx >= 0) {
        const line = lineBuf.slice(0, idx).trim();
        lineBuf = lineBuf.slice(idx + 1);
        idx = lineBuf.indexOf("\n");
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          writeLog(`[agy-acp] non-json: ${line}\n`);
          continue;
        }
        if (!isRecord(msg)) continue;
        if (typeof msg.method === "string" && msg.id !== undefined) {
          if (tools && msg.method === "session/request_permission") {
            const options = isRecord(msg.params) && Array.isArray(msg.params.options) ? msg.params.options : [];
            const allow = options.find((opt) => {
              const kind = opt?.optionKind ?? opt?.kind;
              return kind === "allow_once" || kind === "allow_always";
            });
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" } },
            });
          } else {
            send({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "cancelled" } } });
          }
          continue;
        }
        if (msg.method === "session/update" && isRecord(msg.params) && isRecord(msg.params.update)) {
          const piece = extractChunkText(msg.params.update);
          if (piece) {
            collected += piece;
            writeLog(piece);
          }
          continue;
        }
        if (typeof msg.id === "number" && pending.has(msg.id)) {
          const waiter = pending.get(msg.id);
          pending.delete(msg.id);
          if (isRecord(msg.error)) {
            waiter.reject(new Error(String(msg.error.message ?? JSON.stringify(msg.error))));
          } else {
            waiter.resolve(msg.result);
          }
        }
      }
    });

    (async () => {
      try {
        await request("initialize", {
          protocolVersion: 1,
          clientInfo: { name: clientName, title: clientName, version: "1.0.0" },
          clientCapabilities: tools ? {} : { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        });
        const sessionRes = await request("session/new", { cwd: effectiveCwd, mcpServers: [] });
        if (!isRecord(sessionRes) || typeof sessionRes.sessionId !== "string" || !sessionRes.sessionId) {
          throw new Error("agy acp session/new returned no sessionId");
        }
        const sessionId = sessionRes.sessionId;
        let configOptions = sessionRes.configOptions;

        const modelOpt = findConfigOption(configOptions, (o) => o.id === "model");
        if (modelOpt) {
          const sel = await request("session/set_config_option", {
            sessionId,
            configId: "model",
            value: target.modelSlug,
          });
          if (isRecord(sel)) configOptions = sel.configOptions;
        }

        if (typeof thinking === "string" && thinking.trim()) {
          const thoughtOpt = findConfigOption(configOptions, (o) => o.category === "thought_level");
          const configId = typeof thoughtOpt?.id === "string" ? thoughtOpt.id : undefined;
          if (configId) {
            await request("session/set_config_option", {
              sessionId,
              configId,
              value: thinking.trim(),
            }).catch(() => undefined);
          }
        }

        const trimmedSystem = typeof systemPrompt === "string" ? systemPrompt.trim() : "";
        const fullPrompt = trimmedSystem
          ? ["<system_instructions>", trimmedSystem, "</system_instructions>", "", String(message ?? "")].join("\n")
          : String(message ?? "");

        await request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: fullPrompt }],
        });
        finish(0, collected, null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        writeLog(`[agy-acp] error: ${msg}\n`);
        finish(1, "", msg);
      }
    })();
  });
}
