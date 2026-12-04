#!/usr/bin/env node
// Headless, cross-platform CLI for Rubato onboarding (macOS, Windows, Linux).
// Designed so another agent in another harness (Claude Code, Codex, Antigravity,
// Cursor, OpenCode, etc.) can diagnose, configure, and verify all 5 Rubato
// onboarding steps without touching the GUI.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAuthService } from "../t3-integration/src/auth/service.mjs";
import { createEffortSettings } from "../t3-integration/src/auth/effort.mjs";
import { createBrowserAgentService } from "../t3-integration/src/browser-agent/service.mjs";
import { createCompanionService } from "../t3-integration/src/companion/service.mjs";
import {
  createOnboardingService,
  resolveMsearchStateDir,
} from "../t3-integration/src/onboarding/service.mjs";
import {
  BUNDLE_MANIFEST,
  packagedRuntimeEnv,
  resolveRuntimePaths,
} from "../rubato-pi/src/runtime-paths.mjs";
import { main as runAuthCli } from "./rubato-auth.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_DIR = path.resolve(HERE, "..");
const REPO_OR_BUNDLE_ROOT = path.resolve(HARNESS_DIR, "..");

const VALID_STEPS = new Set(["models", "browser", "computerUse", "memory", "segno"]);

/**
 * When invoked directly from a packaged bundle (`<bundle>/harness/scripts/rubato-onboard.mjs`),
 * populate the packaged runtime env vars so `rubato-auth.mjs` and `effort.mjs` find the
 * bundled Pi engine even without the desktop app spawning them.
 */
export function hydrateBundleEnv(env = process.env, rootDir = REPO_OR_BUNDLE_ROOT) {
  const next = { ...env };
  if (!next.RUBATO_BUNDLE_DIR && existsSync(path.join(rootDir, BUNDLE_MANIFEST))) {
    next.RUBATO_BUNDLE_DIR = rootDir;
  }
  if (next.RUBATO_BUNDLE_DIR && existsSync(path.join(next.RUBATO_BUNDLE_DIR, BUNDLE_MANIFEST))) {
    try {
      const paths = resolveRuntimePaths({ env: next });
      if (paths.mode === "packaged") {
        for (const [k, v] of Object.entries(packagedRuntimeEnv(paths))) {
          if (!next[k]) next[k] = v;
        }
      }
    } catch {
      /* best effort */
    }
  }
  return next;
}

function cliInvokeHint(platform = process.platform) {
  if (platform === "win32") return "%USERPROFILE%\\.rubato\\bin\\rubato-onboard.cmd";
  return "rubato onboard";
}

export function buildNextActions(status, { platform = status.platform ?? process.platform } = {}) {
  const cmd = cliInvokeHint(platform);
  const isWin = platform === "win32";
  const missing = [];
  const nextActions = [];
  const { models, browser, computerUse, memory, segno } = status.steps;

  if (!models.done) {
    missing.push("models");
    nextActions.push({
      step: "models",
      reason: models.authError
        ? `Provider auth failed: ${models.authError}`
        : "No model provider is connected yet.",
      commands: [
        `${cmd} auth status --json`,
        `${cmd} auth set-key <provider> --key-env <ENV_VAR> --json`,
        `${cmd} auth set-setup-token --token-env CLAUDE_SETUP_TOKEN --json`,
        `${cmd} auth login <provider> oauth --json`,
      ],
    });
  }

  if (!browser.done) {
    missing.push("browser");
    const commands = isWin
      ? [
          `${cmd} set-browser --backend ego --json`,
          `${cmd} install-ego --download-only --json`,
        ]
      : [
          `${cmd} set-browser --backend ego --json`,
          `${cmd} install-ego --download-only --json`,
        ];
    nextActions.push({
      step: "browser",
      reason: `Active browser backend (${browser.backend}) is not installed.`,
      commands,
    });
  } else if (browser.soul && !browser.soul.applied && browser.backend === "aside") {
    nextActions.push({
      step: "browser",
      optional: true,
      reason: "Bundled browser-soul.md is not yet applied.",
      commands: [`${cmd} apply-browser-soul --target auto --json`],
    });
  }

  if (!computerUse.done) {
    missing.push("computerUse");
    const reason = !computerUse.installed
      ? "cua-driver is not installed."
      : !computerUse.running
        ? "cua-driver is installed but its daemon is not running."
        : "macOS Accessibility / Screen Recording permissions are missing.";
    const commands = isWin
      ? [
          "Install cua-driver into %LOCALAPPDATA%\\cua-driver\\cua-driver.exe (or on PATH) and start its daemon.",
          "cua-driver status",
        ]
      : [
          "Install CuaDriver.app in /Applications (or cua-driver in ~/.local/bin), start it, and grant Accessibility + Screen Recording permissions.",
          "cua-driver status",
          "cua-driver permissions status --json",
        ];
    nextActions.push({ step: "computerUse", reason, commands });
  }

  if (!memory.done) {
    missing.push("memory");
    const subMissing = [];
    const commands = [];
    if (!memory.redis) {
      subMissing.push("redis");
      commands.push(`${cmd} setup-memory-redis --json`);
    }
    if (!memory.python) {
      subMissing.push("python");
      commands.push(`${cmd} setup-memory-venv --json`);
    }
    if (!memory.java) {
      subMissing.push(`java${memory.expectedJava}`);
      commands.push(
        isWin
          ? `winget install EclipseAdoptium.Temurin.${memory.expectedJava}.JDK`
          : `brew install openjdk@${memory.expectedJava}`,
      );
    }
    if (!memory.apiKey) {
      subMissing.push("openaiApiKey");
      commands.push(`${cmd} set-memory-key --key-env OPENAI_API_KEY --json`);
    }
    nextActions.push({
      step: "memory",
      reason: `Memory search prerequisites missing: ${subMissing.join(", ")}.`,
      commands,
    });
  }

  if (!segno.done) {
    missing.push("segno");
    nextActions.push({
      step: "segno",
      reason: "Segno companion is not enabled yet.",
      commands: [`${cmd} enable-segno --json`],
    });
  }

  return { missing, nextActions };
}

function parseFlags(args) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq >= 0) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = args[i + 1];
    if (
      key === "json" ||
      key === "download-only" ||
      key === "key-stdin" ||
      key === "token-stdin" ||
      key === "help"
    ) {
      flags[key] = true;
    } else if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}

async function readAllStream(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
  }
  return chunks.join("");
}

async function resolveSecretFromFlags(flags, { keyName = "key", env, stdin }) {
  const direct = flags[keyName];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const envName = flags[`${keyName}-env`];
  if (typeof envName === "string" && envName.trim()) {
    const value = env[envName.trim()];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`Environment variable ${envName.trim()} is empty or unset.`);
    }
    return value.trim();
  }
  if (flags[`${keyName}-stdin`]) {
    const raw = (await readAllStream(stdin)).trim();
    if (!raw) throw new Error(`No ${keyName} received on stdin.`);
    return raw;
  }
  throw new Error(`Provide --${keyName} <value>, --${keyName}-env <VAR>, or --${keyName}-stdin.`);
}

function formatStatusText(report) {
  const lines = [
    `Rubato onboarding (${report.platform}): ${report.completedCount}/${report.totalCount} complete${report.allDone ? " — ALL DONE" : ""}`,
  ];
  const s = report.steps;
  lines.push(`  [${s.models.done ? "x" : " "}] 1. models       — ${s.models.done ? `${s.models.connectedCount} connected (${s.models.connectedProviders.join(", ")})` : s.models.authError ? `error: ${s.models.authError}` : "none connected"}`);
  lines.push(`  [${s.browser.done ? "x" : " "}] 2. browser      — backend=${s.browser.backend}, ego=${s.browser.installed.ego ? "installed" : "missing"}, aside=${s.browser.installed.aside ? "installed" : "missing"}`);
  lines.push(`  [${s.computerUse.done ? "x" : " "}] 3. computerUse  — installed=${s.computerUse.installed}, running=${s.computerUse.running}, permissions=${s.computerUse.permissionsGranted}`);
  lines.push(`  [${s.memory.done ? "x" : " "}] 4. memory       — redis=${s.memory.redis}, python=${s.memory.python}, java${s.memory.expectedJava}=${s.memory.java}, apiKey=${s.memory.apiKey}`);
  lines.push(`  [${s.segno.done ? "x" : " "}] 5. segno        — enabled=${s.segno.enabled}`);
  if (report.nextActions.length > 0) {
    lines.push("", "Next actions:");
    for (const item of report.nextActions) {
      lines.push(`  - [${item.step}] ${item.reason}`);
      for (const c of item.commands) lines.push(`      ${c}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function buildGuide(platform = process.platform) {
  const cmd = cliInvokeHint(platform);
  return {
    platform,
    summary: "Complete Rubato's 5 onboarding steps headlessly without GUI clicks.",
    workflow: [
      `1. Inspect current state: ${cmd} status --json`,
      `2. Connect >=1 model provider: ${cmd} auth set-key <provider> --key-env <VAR> --json  (or set-setup-token / login <provider> oauth --json)`,
      `   Optional thinking effort: ${cmd} set-effort medium --json`,
      `3. Browser agent: ${cmd} set-browser --backend ${platform === "win32" ? "ego" : "ego|aside"} --json  (+ install-ego --download-only / apply-browser-soul)`,
      `4. Computer use: ensure cua-driver is installed and running (macOS also needs Accessibility + Screen Recording permissions).`,
      `5. Memory search (msearch): ${cmd} setup-memory-redis --json, ${cmd} setup-memory-venv --json, install JDK 17, and ${cmd} set-memory-key --key-env OPENAI_API_KEY --json`,
      `6. Segno companion: ${cmd} enable-segno --json`,
      `7. Verify: ${cmd} verify --json  (exits 0 when complete; supports --require models,browser,segno)`,
    ],
  };
}

function usageText(platform = process.platform) {
  const cmd = cliInvokeHint(platform);
  return [
    `Usage: ${cmd} <command> [options]`,
    "",
    "Commands:",
    "  status [--json]                                  Show 5-step onboarding status & next actions",
    "  verify [--require s1,s2] [--json]                Exit 0 if all (or required) steps pass, 1 otherwise",
    "  guide [--json]                                   Print headless onboarding runbook for agents",
    "  auth <subcommand...> [--json]                    Run rubato-auth (status, set-key, set-setup-token, login, ...)",
    "  set-effort <level> [--model <p/m>] [--json]      Set default or per-model thinking effort",
    "  set-browser [--backend ego|aside] [--tier ...]   Configure browser agent settings",
    "              [--ego-model <p/m>] [--json]",
    "  apply-browser-soul [--target auto|aside|ego]     Apply bundled browser-soul.md",
    "  install-ego [--download-only] [--json]           Download (and optionally launch) ego (lite) installer",
    "  set-memory-key (--key|--key-env|--key-stdin)     Save OPENAI_API_KEY for memory search embeddings",
    "  setup-memory-redis [--json]                      Start local Redis (Docker on Windows, launchd on macOS)",
    "  setup-memory-venv [--json]                       Create/sync ~/.rubato/msearch/.venv from requirements.lock",
    "  enable-segno [--json]                            Enable Segno companion",
    "  disable-segno [--json]                           Disable Segno companion",
    "",
  ].join("\n");
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const platform = io.platform ?? process.platform;
  const harnessDir = io.harnessDir ?? HARNESS_DIR;
  const env = hydrateBundleEnv(io.env ?? process.env, path.resolve(harnessDir, ".."));
  const home = env.HOME ?? env.USERPROFILE ?? homedir();

  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h" || command === "help") {
    stdout.write(usageText(platform));
    return 0;
  }

  if (command === "auth") {
    const prevExit = process.exitCode;
    process.exitCode = 0;
    try {
      await runAuthCli(rest, { env, home, stdout, stderr, stdin });
      return process.exitCode || 0;
    } finally {
      if (prevExit !== undefined) process.exitCode = prevExit;
    }
  }

  const { positionals, flags } = parseFlags(rest);
  const asJson = Boolean(flags.json);
  const reply = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);

  if (command === "guide") {
    const g = buildGuide(platform);
    if (asJson) reply(g);
    else stdout.write(`${g.summary}\n\n${g.workflow.join("\n")}\n`);
    return 0;
  }

  const authSvc = io.authService ?? createAuthService({ env });
  const browserSvc = io.browserService ?? createBrowserAgentService({ platform, env });
  const companionSvc = io.companionService ?? createCompanionService({ env });
  const effortSvc = io.effortService ?? createEffortSettings({ env });
  const onboardingSvc = io.onboardingService ?? createOnboardingService({
    platform,
    env,
    harnessDir,
    getAuthStatus: () => authSvc.handle("status"),
    getBrowserStatus: () => browserSvc.handle("status"),
    getCompanionStatus: () => companionSvc.handle("status"),
    enableCompanion: () => companionSvc.handle("save-settings", { patch: { enabled: true } }),
  });

  const enrichStatus = (raw) => {
    const { missing, nextActions } = buildNextActions(raw, { platform });
    return {
      ...raw,
      missing,
      nextActions,
      paths: {
        harnessDir,
        bundleDir: env.RUBATO_BUNDLE_DIR || null,
        t3Home: env.RUBATO_T3_HOME || env.T3CODE_HOME || path.join(home, ".rubato", "t3-home"),
        msearchStateDir: resolveMsearchStateDir({ env }),
      },
    };
  };

  try {
    if (command === "status") {
      const report = enrichStatus(await onboardingSvc.handle("status"));
      if (asJson) reply(report);
      else stdout.write(formatStatusText(report));
      return 0;
    }

    if (command === "verify") {
      const report = enrichStatus(await onboardingSvc.handle("status"));
      const required = typeof flags.require === "string"
        ? flags.require.split(",").map((s) => s.trim()).filter(Boolean)
        : [...VALID_STEPS];
      const unknown = required.filter((s) => !VALID_STEPS.has(s));
      if (unknown.length > 0) {
        throw new Error(`Unknown step(s) in --require: ${unknown.join(", ")}. Valid: ${[...VALID_STEPS].join(", ")}`);
      }
      const failed = required.filter((s) => !report.steps[s]?.done);
      const ok = failed.length === 0;
      const payload = { ok, required, failed, ...report };
      if (asJson) reply(payload);
      else {
        stdout.write(formatStatusText(report));
        stdout.write(ok ? "VERIFIED: all required onboarding steps are complete.\n" : `INCOMPLETE: ${failed.join(", ")}\n`);
      }
      return ok ? 0 : 1;
    }

    if (command === "set-effort") {
      const level = positionals[0] ?? flags.level;
      const model = flags.model;
      if (!level) throw new Error("Usage: set-effort <off|minimal|low|medium|high|xhigh|max> [--model <provider/model>]");
      const updated = model
        ? await effortSvc.setModel(model, level)
        : await effortSvc.setDefault(level);
      const payload = { ok: true, effort: updated };
      if (asJson) reply(payload);
      else stdout.write(`Updated thinking effort (${model ?? "default"}) to ${level}.\n`);
      return 0;
    }

    if (command === "set-browser") {
      const patch = {};
      if (typeof flags.backend === "string") patch.backend = flags.backend;
      if (typeof flags.tier === "string") patch.tier = flags.tier;
      if (typeof flags["ego-model"] === "string") patch.egoModel = flags["ego-model"];
      if (typeof flags["ego-effort"] === "string") patch.egoThinkingLevel = flags["ego-effort"];
      if (Object.keys(patch).length === 0) {
        throw new Error("Provide at least one option: --backend, --tier, --ego-model, or --ego-effort.");
      }
      const browser = await browserSvc.handle("update", patch);
      const status = enrichStatus(await onboardingSvc.handle("status"));
      const payload = { ok: true, browser, status };
      if (asJson) reply(payload);
      else stdout.write(`Updated browser agent settings (effective backend: ${browser.effectiveBackend}).\n`);
      return 0;
    }

    if (command === "apply-browser-soul") {
      const target = typeof flags.target === "string" ? flags.target : "auto";
      const result = await onboardingSvc.handle("apply-browser-soul", { target });
      const payload = { ...result, status: enrichStatus(result.status) };
      if (asJson) reply(payload);
      else stdout.write(`Applied browser-soul.md (applied=${result.applied.length}, unchanged=${result.unchanged.length}).\n`);
      return 0;
    }

    if (command === "install-ego") {
      const result = await onboardingSvc.handle("install-ego", { downloadOnly: Boolean(flags["download-only"]) });
      const payload = { ok: true, ...result, status: enrichStatus(result.status) };
      if (asJson) reply(payload);
      else stdout.write(`ego (lite) installer ${result.launched ? "launched" : "downloaded"}: ${result.path}\n`);
      return 0;
    }

    if (command === "set-memory-key") {
      const apiKey = await resolveSecretFromFlags(flags, { keyName: "key", env, stdin });
      const raw = await onboardingSvc.handle("save-memory-key", { apiKey });
      const status = enrichStatus(raw);
      const payload = { ok: true, status };
      if (asJson) reply(payload);
      else stdout.write(`Saved OPENAI_API_KEY to ${status.paths.msearchStateDir}.\n`);
      return 0;
    }

    if (command === "setup-memory-redis") {
      const status = enrichStatus(await onboardingSvc.handle("setup-msearch-redis"));
      const payload = { ok: true, status };
      if (asJson) reply(payload);
      else stdout.write(`Memory search Redis setup complete (redis=${status.steps.memory.redis}).\n`);
      return 0;
    }

    if (command === "setup-memory-venv") {
      const result = await onboardingSvc.handle("setup-msearch-venv");
      const payload = { ok: true, ...result, status: enrichStatus(result.status) };
      if (asJson) reply(payload);
      else stdout.write(`Memory search Python venv ready at ${result.venvDir} (${result.installer}).\n`);
      return 0;
    }

    if (command === "enable-segno") {
      const status = enrichStatus(await onboardingSvc.handle("enable-segno"));
      const payload = { ok: true, status };
      if (asJson) reply(payload);
      else stdout.write(`Segno companion enabled (done=${status.steps.segno.done}).\n`);
      return 0;
    }

    if (command === "disable-segno") {
      await companionSvc.handle("save-settings", { patch: { enabled: false } });
      const status = enrichStatus(await onboardingSvc.handle("status"));
      const payload = { ok: true, status };
      if (asJson) reply(payload);
      else stdout.write(`Segno companion disabled.\n`);
      return 0;
    }

    const errMsg = `Unknown command: ${command}`;
    if (asJson) reply({ error: { code: "usage", message: errMsg } });
    else stderr.write(`${errMsg}\n\n${usageText(platform)}`);
    return 2;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : "failed";
    if (asJson) reply({ error: { code, message } });
    else stderr.write(`rubato onboard: ${message}\n`);
    return 1;
  }
}

function isDirectEntrypoint(argv1, moduleUrl, platform = process.platform) {
  if (!argv1) return false;
  const resolvedArg = path.resolve(argv1);
  const resolvedMod = path.resolve(fileURLToPath(moduleUrl));
  return platform === "win32"
    ? resolvedArg.toLowerCase() === resolvedMod.toLowerCase()
    : resolvedArg === resolvedMod || pathToFileURL(resolvedArg).href === moduleUrl;
}

if (isDirectEntrypoint(process.argv[1], import.meta.url)) {
  main().then(
    (code) => { process.exitCode = code; },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
