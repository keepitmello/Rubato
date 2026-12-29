import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import {
  agyAccountRawLabel,
  agyInstanceProfile,
  eligibleAgyInstances,
  isIsolatedAgyInstance,
  parseAgySettings,
  primaryAgyInstance,
  resolveAgyBinaryPath,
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

const STOP_ESCALATE_MS = 1_500;
const STOP_DEADLINE_MS = 2_500;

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

export function normalizeAgyEffort(effort) {
  const value = String(effort ?? "").trim().toLowerCase();
  if (!value) return undefined;
  if (value === "off" || value === "minimal" || value === "low") return "low";
  if (value === "medium") return "medium";
  if (value === "high") return "high";
  if (value === "xhigh" || value === "extra_high" || value === "extra-high") return "xhigh";
  if (value === "max") return "max";
  return value;
}

export function selectAgyEffort(effort, allowed) {
  const desired = normalizeAgyEffort(effort);
  if (!desired) return undefined;
  if (!Array.isArray(allowed) || allowed.length === 0) return desired;
  const pick = (...candidates) => candidates.find((candidate) => allowed.includes(candidate));
  if (desired === "max") {
    return pick("max", "xhigh", "extra_high", "high");
  }
  if (desired === "xhigh") {
    return pick("xhigh", "extra_high", "high");
  }
  return pick(desired);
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
  const binaryPath = resolveAgyBinaryPath(instance, { env, stateDir, platform });
  if (!binaryPath) {
    throw new Error(
      `AGY account ${instanceId} has no binaryPath configured and no managed Antigravity runtime is installed`,
    );
  }

  const isolated = isIsolatedAgyInstance(instance);
  const profileArgs = isolated
    ? ["--gemini-dir", agyInstanceProfile(instanceId, instance, stateDir, home), "--app-data-dir", "antigravity-acp"]
    : [];
  const baseEnv = cleanAgyEnv(env, home);
  const headlessLinux = platform === "linux" && !env?.DISPLAY && !env?.WAYLAND_DISPLAY;
  const finalEnv = isolated || headlessLinux ? { ...baseEnv, ...ISOLATED_AGY_TOKEN_ENV } : baseEnv;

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
 * - `tools: "read-only"`: sandboxed read-only turn without `--dangerously-skip-permissions`;
 *   read/search inside `addDirs` work natively while every write/execute permission request is cancelled.
 * - `tools: true`: autonomous tool-enabled turn (dreams) with `--dangerously-skip-permissions`
 *   and explicit `addDirs` / `extraEnv`.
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
  stopGraceMs = STOP_ESCALATE_MS,
  stopDeadlineMs = STOP_DEADLINE_MS,
}) {
  let log = null;
  let logHealthy = false;
  let logAtLineStart = true;

  if (logPath) {
    try {
      log = createWriteStream(logPath, { flags: "w" });
      logHealthy = true;
      log.on("error", () => {
        logHealthy = false;
      });
    } catch {
      log = null;
      logHealthy = false;
    }
  }

  const writeLogText = (text) => {
    if (!log || !logHealthy || log.writableEnded || log.destroyed || !text) return;
    try {
      log.write(text);
      logAtLineStart = text.endsWith("\n");
    } catch {
      logHealthy = false;
    }
  };

  const writeDiag = (line) => {
    const prefix = logAtLineStart ? "" : "\n";
    writeLogText(`${prefix}${line}\n`);
  };

  const closeLog = () => new Promise((resolve) => {
    if (!log || !logHealthy || log.writableEnded || log.destroyed) {
      resolve();
      return;
    }
    let done = false;
    const settle = () => {
      if (done) return;
      done = true;
      resolve();
    };
    log.once("error", settle);
    log.once("close", settle);
    try {
      log.end(settle);
    } catch {
      settle();
    }
  });

  if (signal?.aborted) {
    writeDiag("[agy-acp] aborted before start");
    await closeLog();
    return { code: null, stdout: "", stderr: "", error: "Aborted" };
  }

  let target;
  try {
    target = resolveAgyTarget(model, env);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeDiag(`[agy-acp] ${msg}`);
    await closeLog();
    return { code: 1, stdout: "", stderr: msg, error: msg };
  }

  const effectiveCwd = (typeof cwd === "string" && cwd.trim()) ? cwd : target.env.HOME;
  const readOnly = tools === "read-only";
  const allowWrites = tools === true;
  const dirs = (allowWrites || readOnly) ? uniquePaths([effectiveCwd, ...addDirs]) : [];
  const args = [
    "acp",
    ...(readOnly ? ["--sandbox"] : []),
    "--include-default-customizations=false",
    ...(allowWrites ? ["--dangerously-skip-permissions"] : []),
    ...dirs.flatMap((dir) => ["--add-dir", dir]),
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
      writeDiag(`[agy-acp] spawn error: ${msg}`);
      void closeLog().then(() => resolve({ code: 1, stdout: "", stderr: msg, error: msg }));
      return;
    }

    try { onSpawn?.(child); } catch { /* ignore */ }

    let settled = false;
    let exited = child.exitCode !== null && child.exitCode !== undefined
      || child.signalCode !== null && child.signalCode !== undefined;
    let nextId = 1;
    let lineBuf = "";
    let collected = "";
    let stderrText = "";
    const pending = new Map();
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    const waitForChildExit = () => new Promise((resolveExit) => {
      if (exited || typeof child.pid !== "number") {
        resolveExit();
        return;
      }
      let done = false;
      const onDone = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        clearTimeout(deadlineTimer);
        child.removeListener?.("close", onDone);
        child.removeListener?.("exit", onDone);
        resolveExit();
      };
      child.once?.("close", onDone);
      child.once?.("exit", onDone);
      const killTimer = setTimeout(() => {
        if (!exited) {
          try { child.kill("SIGKILL"); } catch { /* ignore */ }
        }
      }, stopGraceMs);
      killTimer.unref?.();
      const deadlineTimer = setTimeout(onDone, stopDeadlineMs);
      deadlineTimer.unref?.();
    });

    const finish = (code, stdout, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      for (const [, waiter] of pending) waiter.reject(new Error("agy acp exited"));
      pending.clear();
      try { child.stdin?.end?.(); } catch { /* ignore */ }
      if (!exited) {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
      }
      void waitForChildExit()
        .then(() => closeLog())
        .then(() => resolve({ code, stdout, stderr: stderrText, error }));
    };

    const onAbort = () => {
      writeDiag("[agy-acp] aborted");
      finish(null, collected, "Aborted");
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      const msg = `timed out after ${timeoutMs}ms`;
      writeDiag(`[agy-acp] ${msg}`);
      finish(124, collected, msg);
    }, timeoutMs);
    timer.unref?.();

    const send = (payload) => {
      if (settled || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return;
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        writeDiag(`[agy-acp] stdin write error: ${msg}`);
        finish(1, "", msg);
      }
    };

    const request = (method, params) => new Promise((res, rej) => {
      if (settled) {
        rej(new Error("agy acp already settled"));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve: res, reject: rej });
      send({ jsonrpc: "2.0", id, method, params });
    });

    // Attach stdin error handler before first write to prevent unhandled EPIPE crashes.
    child.stdin?.on?.("error", (err) => {
      if (settled) return;
      const msg = err instanceof Error ? err.message : String(err);
      writeDiag(`[agy-acp] stdin error: ${msg}`);
      finish(1, "", msg);
    });

    child.stderr?.on?.("data", (chunk) => {
      const str = typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
      stderrText += str;
      writeLogText(str);
    });

    child.on("error", (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      writeDiag(`[agy-acp] spawn error: ${msg}`);
      finish(1, "", msg);
    });

    child.on("close", (code) => {
      exited = true;
      const remErr = stderrDecoder.end();
      if (remErr) {
        stderrText += remErr;
        writeLogText(remErr);
      }
      const remOut = stdoutDecoder.end();
      if (remOut && !settled) processStdoutChunk(remOut);
      if (!settled) {
        const msg = stderrText.trim() || `closed early with code ${code}`;
        writeDiag(`[agy-acp] closed early with code ${code}`);
        // Premature close before session/prompt end_turn is always failure, even on exit 0.
        finish(code && code !== 0 ? code : 1, collected, msg);
      }
    });

    const processStdoutChunk = (text) => {
      if (settled) return;
      lineBuf += text;
      let idx = lineBuf.indexOf("\n");
      while (idx >= 0) {
        const line = lineBuf.slice(0, idx).trim();
        lineBuf = lineBuf.slice(idx + 1);
        idx = lineBuf.indexOf("\n");
        if (!line || settled) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          writeDiag(`[agy-acp] non-json: ${line}`);
          continue;
        }
        if (!isRecord(msg)) continue;
        if (typeof msg.method === "string" && msg.id !== undefined) {
          if (allowWrites && msg.method === "session/request_permission") {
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
            writeLogText(piece);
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
    };

    child.stdout?.on?.("data", (chunk) => {
      if (settled) return;
      const text = typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
      processStdoutChunk(text);
    });

    (async () => {
      try {
        await request("initialize", {
          protocolVersion: 1,
          clientInfo: { name: clientName, title: clientName, version: "1.0.0" },
          clientCapabilities: (allowWrites || readOnly)
            ? {}
            : { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        });
        const sessionRes = await request("session/new", { cwd: effectiveCwd, mcpServers: [] });
        if (!isRecord(sessionRes) || typeof sessionRes.sessionId !== "string" || !sessionRes.sessionId) {
          throw new Error("agy acp session/new returned no sessionId");
        }
        const sessionId = sessionRes.sessionId;
        let configOptions = sessionRes.configOptions;

        const modelOpt = findConfigOption(configOptions, (o) => o.id === "model");
        if (!modelOpt) {
          throw new Error(`AGY does not expose a model selector for ${target.modelSlug}.`);
        }
        const sel = await request("session/set_config_option", {
          sessionId,
          configId: "model",
          value: target.modelSlug,
        });
        if (isRecord(sel) && Array.isArray(sel.configOptions)) {
          configOptions = sel.configOptions;
        }
        const activeModel = findConfigOption(configOptions, (o) => o.id === "model")?.currentValue;
        if (activeModel !== target.modelSlug) {
          throw new Error(`AGY did not confirm requested model ${target.modelSlug} (got ${activeModel ?? "none"}).`);
        }

        if (normalizeAgyEffort(thinking)) {
          const thoughtOpt = findConfigOption(configOptions, (o) => o.category === "thought_level");
          const configId = typeof thoughtOpt?.id === "string" ? thoughtOpt.id : undefined;
          if (configId) {
            const allowed = Array.isArray(thoughtOpt.options)
              ? thoughtOpt.options.map((o) => (isRecord(o) ? o.value : o)).filter((v) => typeof v === "string")
              : [];
            const selectedEffort = selectAgyEffort(thinking, allowed);
            if (selectedEffort) {
              await request("session/set_config_option", {
                sessionId,
                configId,
                value: selectedEffort,
              }).catch(() => undefined);
            }
          }
        }

        const trimmedSystem = typeof systemPrompt === "string" ? systemPrompt.trim() : "";
        const fullPrompt = trimmedSystem
          ? ["<system_instructions>", trimmedSystem, "</system_instructions>", "", String(message ?? "")].join("\n")
          : String(message ?? "");

        const promptRes = await request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: fullPrompt }],
        });
        const stopReason = isRecord(promptRes) ? promptRes.stopReason : undefined;
        if (stopReason !== "end_turn") {
          throw new Error(`Antigravity stopped: ${stopReason ?? "incomplete turn"}`);
        }
        finish(0, collected, null);
      } catch (err) {
        if (settled) return;
        const msg = err instanceof Error ? err.message : String(err);
        writeDiag(`[agy-acp] error: ${msg}`);
        finish(1, "", msg);
      }
    })();
  });
}
