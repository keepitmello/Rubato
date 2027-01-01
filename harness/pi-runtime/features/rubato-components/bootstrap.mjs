import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PI_VERSION } from "./pi-version.mjs";
import { DefaultResourceLoader, SettingsManager, createAgentSession } from "../../node_modules/@earendil-works/pi-coding-agent/dist/index.js";
import { createPiRpcSpawnRuntime, createStockChildInProcessSession, loadPiChildInProcessFactories, resolvePiChildProviderProfile, resolveStockRpcEntry } from "../child-runtime/stock-rpc-runtime.mjs";
import { createMcpProducerRegistry } from "../mcp-producers/index.mjs";
import { createMcpExtension } from "../mcp/index.mjs";
import { ToolSearchService, createToolSearchExtension } from "../tool-search/index.mjs";
import { createServiceTierFeature } from "../service-tier/extension.mjs";
import terminal from "../terminal/src/index.ts";
import mediaTools from "../media-tools/src/index.mjs";
import { importHarnessModule } from "../media-tools/src/harness-root.mjs";
import { loopGuardExtension, registerApplyPatchExtension, toolPairGuardExtension } from "../tool-guards/index.mjs";
import { createBashTimeoutExtension, createGuiCommandGuardExtension, createHooksExtension, createPatchReadPolicy } from "../tool-policy/index.mjs";
import { createProvidersExtension } from "../../node_modules/@earendil-works/pi-ai/dist/rubato-features/providers/extension.mjs";
import { createProviderExecution } from "../../node_modules/@earendil-works/pi-ai/dist/rubato-features/provider-execution/extension.mjs";
import { createGptAccountExtension } from "../../node_modules/@earendil-works/pi-ai/dist/rubato-features/providers/auth-pool/gpt-account.mjs";
import { createContextNotesExtension } from "../../node_modules/@earendil-works/pi-coding-agent/dist/rubato-features/context-notes/extension.mjs";
import { createPromptRulesExtensionFactories, createTodoExtension } from "../prompt-rules/index.mjs";
import { createCompactionExtensionFactories } from "../compaction/index.mjs";
import { createConfigReloadExtensionFactories } from "../config-reload/index.mjs";
import { createGoalExtension, createUserCommandsAgentFactories } from "../user-commands-agent/index.mjs";
import { createUserCommandSessionFactories } from "../user-commands-session/index.mjs";
import { createSessionTitleFactories } from "../session-title/index.mjs";
import { resolveLiveModelGuide } from "../session-link/model-guide-runtime.mjs";
import { createSessionLinkFactories, installModelGuideRuntime } from "../session-link/index.mjs";
import { createCompanionMessengerFactories } from "../companion-messenger/index.mjs";
import { createCompanionHomeFactories } from "../companion-home/index.mjs";
import { createCompanionAppsFactory } from "../companion-home/apps-tool.mjs";
import { createCompanionCallFactories } from "../companion-home/call.mjs";
import { createAdapterHookFactories } from "../adapter-hooks/index.mjs";
import { createRemoteSurfaceFactories } from "../remote-surface/index.mjs";
import { createTuiInputFactories } from "../tui-input/index.mjs";
import codemode from "../codemode/src/index.ts";
import { createRemovedToolHintRegistrar } from "../codemode/src/extension/stock-host-adapter.ts";
import { createRubatoChildComponentExtension, createRubatoComponentExtension, createSessionClosing } from "./extensions/rubato.js";
import { validateBuildReceipt } from "./payload-manifest.mjs";
import { validateInBatches } from "./validate-stage.mjs";
import { applyFeatureToggles, readDisabledFeatures } from "./feature-toggles.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let validatedAssetsPromise = null;
export async function validateRubatoBundleAssets() {
  if (!validatedAssetsPromise) {
    validatedAssetsPromise = (async () => {
      const receipt = JSON.parse(await readFile(join(here, "rubato-build.json"), "utf8"));
      const lockSha256 = createHash("sha256").update(await readFile(new URL("../../package-lock.json", import.meta.url))).digest("hex");
      const payloads = validateBuildReceipt(receipt, { stockVersion: PI_VERSION, lockSha256 });
      const root = await realpath(here);
      await validateInBatches(payloads, async entry => {
        const path = entry.path;
        const resolved = await realpath(join(here, path));
        const rel = relative(root, resolved);
        if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel)) throw new Error(`Rubato asset escaped bundle root: ${path}`);
        const actual = createHash("sha256").update(await readFile(resolved)).digest("hex");
        if (actual !== entry.sha256) throw new Error(`Required Rubato bundle hash mismatch: ${path}`);
      });
    })().catch((error) => {
      validatedAssetsPromise = null;
      throw error;
    });
  }
  return validatedAssetsPromise;
}

function sessionMcpFactory(options, cwd, env) {
  const extension = createMcpExtension(options);
  return async (pi) => {
    const user = await importHarnessModule("scripts/control/workflow-mcp.mjs", { env });
    user?.registerUserMcpServers(options.servers, { cwd, env });
    return extension(pi);
  };
}

/** Explicit stock ExtensionFactory assembly; no session/agent-loop replacement.
 * Current selected features only. The stage receipt continues to deny full parity.
 */
export function createRubatoExtensionFactories({ cwd, agentDir, settingsManager, modelRuntime, codemodeOptions, mcpOptions = {}, terminalOptions = {}, providerOptions = {}, env = process.env, hosted = false, externalBridge = false, sessionLink } = {}) {
  if (!cwd || !agentDir) throw new Error("Rubato candidate requires explicit cwd and agentDir");
  if (!modelRuntime || typeof modelRuntime.streamSimple !== "function") throw new Error("Rubato candidate requires the parent's canonical stock ModelRuntime");
  const settings = settingsManager ?? SettingsManager.create(cwd, agentDir);
  const servers = createMcpProducerRegistry({ registrationCwd: cwd });
  const toolSearch = new ToolSearchService();
  const serviceTier = externalBridge ? null : createServiceTierFeature({ agentDir, settingsManagerFactory: () => settings });
  const providerExecution = externalBridge ? null : createProviderExecution({ cursorProviderFactory: providerOptions.routeFactories?.cursor });
  // Pi tears a session down one extension at a time in this list's order. This signal's extension
  // goes first so the components stop waking the session before anything else starts closing it.
  const sessionClosing = createSessionClosing();
  const patchPolicy = createPatchReadPolicy(agentDir);
  const patchExtension = (pi) => registerApplyPatchExtension(pi, patchPolicy.canPreview);
  const componentFactory = servers.wrapFactory(createRubatoComponentExtension({ resolveCwd: () => cwd, env, sessionClosing, createTaskOptions: ({ createTaskRunnerFactories }) => ({
    // Stock ExtensionAPI does not expose Senpi's registration-time pi.cwd.
    // Bind task storage to this session, never the hosting process directory.
    resolveCwd: () => cwd,
    runnerFactories: createStockTaskRunnerFactories({ agentDir, modelRuntime, createTaskRunnerFactories, env }),
  }) }), { sourcePath: join(here, "extensions/rubato.js"), registrationCwd: cwd });
  if (externalBridge) {
    // External MCP bridges (e.g. official AGY) own their own model loop, compaction, titles,
    // and TUI. Keep every tool, guard, policy, and subagent runner while skipping Pi-only UI
    // and session-record extensions that the bridge hides anyway.
    const bridgeFactories = [
      { name: "rubato-session-closing", factory: sessionClosing.extension },
      { name: "rubato-loop-guard", factory: loopGuardExtension },
      { name: "rubato-hooks", factory: createHooksExtension({
        agentDir,
        isTrusted: async (handler) => handler.source?.sourcePath === join(agentDir, "hooks.json"),
      }) },
      { name: "rubato-permission", factory: patchPolicy.permission },
      { name: "providers", factory: createProvidersExtension({ ...providerOptions,
        agentDir,
        modelRuntime,
        env: { ...env, ...providerOptions.env, RUBATO_PI_CODING_AGENT_DIR: agentDir } }) },
      { name: "rubato-multi-account", factory: createGptAccountExtension({
        agentDir,
        env: { ...env, ...providerOptions.env, RUBATO_PI_CODING_AGENT_DIR: agentDir },
      }) },
      { name: "rubato-gpt-apply-patch", factory: patchExtension },
      { name: "rubato-todo", factory: createTodoExtension() },
      { name: "rubato-goal", factory: createGoalExtension({ agentDir, env }) },
      ...createSessionLinkFactories({ sessionLink, companion: false, env, externalBridge: true }),
      createCompanionAppsFactory(env),
      ...createAdapterHookFactories().filter((item) => item.name !== "rubato-measurement"),
      { name: "rubato-bash-timeout", factory: createBashTimeoutExtension() },
      { name: "rubato-gui-command-guard", factory: createGuiCommandGuardExtension() },
      { name: "terminal", factory: (pi) => terminal(pi, { ...terminalOptions, createSettingsManager: () => settings }) },
      { name: "media-tools", factory: (pi) => mediaTools(pi, { cwd, env, createSettingsManager: () => settings }) },
      { name: "codemode", factory: (pi) => codemode(pi, codemodeOptions) },
      { name: "tool-search", factory: createToolSearchExtension(toolSearch) },
      { name: "rubato-components", factory: withRemovedToolHints(componentFactory) },
      { name: "mcp", factory: sessionMcpFactory({ ...mcpOptions, agentDir, servers, toolSearchService: toolSearch }, cwd, env) },
    ];
    const toggles = applyFeatureToggles(bridgeFactories, readDisabledFeatures({ agentDir, env }));
    return { extensionFactories: toggles.extensionFactories, disabledFeatures: toggles.disabled, unknownDisabledFeatures: toggles.unknown,
      servers, toolSearch, serviceTier, settingsManager: settings, sessionClosing };
  }
  const extensionFactories = [
    { name: "rubato-session-closing", factory: sessionClosing.extension },
    { name: "rubato-assets", factory: async () => validateRubatoBundleAssets() },
    { name: "rubato-loop-guard", factory: loopGuardExtension },
    { name: "rubato-hooks", factory: createHooksExtension({
      agentDir,
      isTrusted: async (handler) => handler.source?.sourcePath === join(agentDir, "hooks.json"),
    }) },
    { name: "rubato-permission", factory: patchPolicy.permission },
    { name: "providers", factory: createProvidersExtension({ ...providerOptions,
      routeFactories: { ...providerOptions.routeFactories, cursor: providerExecution.cursorRouteFactory },
      agentDir,
      modelRuntime,
      env: { ...env, ...providerOptions.env, RUBATO_PI_CODING_AGENT_DIR: agentDir } }) },
    { name: "rubato-multi-account", factory: createGptAccountExtension({
      agentDir,
      env: { ...env, ...providerOptions.env, RUBATO_PI_CODING_AGENT_DIR: agentDir },
    }) },
    { name: "provider-execution", factory: providerExecution.extension },
    { name: "service-tier", factory: serviceTier.extension },
    { name: "rubato-gpt-apply-patch", factory: patchExtension },
    // The compaction overlay reads the session's resolved mode from `env`. A hosted worker's
    // env is its own copy, so writing it reaches only this worker; the server's shared
    // process.env is never written.
    { name: "context-notes", factory: createContextNotesExtension({ agentDir, settingsManager: settings, env, propagateEnv: !hosted || env !== process.env, registerSelfSessionTools: !sessionLink }) },
    ...createCompactionExtensionFactories({ settingsManager: settings, env }),
    // `env` names this session's role: the engine runs the companion's conversation under its own.
    ...createPromptRulesExtensionFactories({ settingsManager: settings, env }),
    ...createConfigReloadExtensionFactories({ settingsManager: settings, agentDir, cwd }),
    ...createUserCommandsAgentFactories({ agentDir, env }),
    ...createUserCommandSessionFactories(),
    ...createSessionTitleFactories(),
    // `sessionLink` comes from the engine (pi-server hosted-runtime.mjs); outside it the tools stay unregistered.
    // The companion follows the conversations it starts through the messages they send it, so it
    // gets no tool that waits on one (harness/prompts/companion/tools.pi.md).
    ...createSessionLinkFactories({ sessionLink, companion: env.RUBATO_PI_ROLE === "companion", env }),
    createCompanionAppsFactory(env),
    // The companion's only way out to a messenger; the message is queued and held for approval
    // unless it is addressed to the person (harness/companion/messenger).
    ...(env.RUBATO_PI_ROLE === "companion" ? createCompanionMessengerFactories({ sessionLink,
      telegram: env.RUBATO_COMPANION_TELEGRAM === "1" }) : []),
    // Segno's daily/diary and inbox tools: its own home, no engine binding needed.
    ...(env.RUBATO_PI_ROLE === "companion" ? createCompanionHomeFactories({ sessionLink, env }) : []),
    ...(env.RUBATO_PI_ROLE === "companion" ? createCompanionCallFactories({ env }) : []),
    ...(env.RUBATO_PI_ROLE === "companion" ? JSON.parse(env.RUBATO_COMPANION_EXTENSIONS || "[]").map(file => ({
      name: `personal-companion:${file}`,
      factory: async pi => {
        const extension = await import(pathToFileURL(file).href);
        if (typeof extension.createExtension !== "function")
          throw new TypeError(`A personal companion extension must export createExtension({env}): ${file}`);
        return extension.createExtension({ env, runtimeRoot })(pi);
      },
    })) : []),
    ...createAdapterHookFactories(),
    ...createRemoteSurfaceFactories({ env, hosted }),
    ...createTuiInputFactories(),
    { name: "rubato-bash-timeout", factory: createBashTimeoutExtension() },
    { name: "rubato-gui-command-guard", factory: createGuiCommandGuardExtension() },
    // The companion gets no watch tool either: it learns of other conversations from their messages.
    { name: "terminal", factory: (pi) => terminal(env.RUBATO_PI_ROLE === "companion" ? withoutTools(pi, COMPANION_WITHHELD_TERMINAL_TOOLS) : pi,
      { ...terminalOptions, createSettingsManager: () => settings }) },
    { name: "media-tools", factory: (pi) => mediaTools(pi, { cwd, env, createSettingsManager: () => settings }) },
    { name: "codemode", factory: (pi) => codemode(pi, codemodeOptions) },
    { name: "tool-search", factory: createToolSearchExtension(toolSearch) },
    { name: "rubato-components", factory: withRemovedToolHints(componentFactory) },
    { name: "mcp", factory: sessionMcpFactory({ ...mcpOptions, agentDir, servers, toolSearchService: toolSearch }, cwd, env) },
    { name: "rubato-tool-pair-guard", factory: toolPairGuardExtension },
    { name: "service-tier-consumers", factory: (pi) => {
      let unsubscribe;
      pi.rpc.handle("rubato.service-tier.status", () => serviceTier.getState());
      pi.on("session_start", (_event, ctx) => {
        unsubscribe?.();
        const update = (state) => {
          ctx.ui.setStatus("rubato-fast", state.ultrafast ? "⚡ Ultrafast" : state.active ? "⚡ Fast" : undefined);
          pi.rpc.emit("rubato.service-tier.updated", state);
        };
        unsubscribe = serviceTier.onChange(update);
      });
      pi.on("session_shutdown", () => { unsubscribe?.(); unsubscribe = undefined; });
    } },
  ];
  const toggles = applyFeatureToggles(extensionFactories, readDisabledFeatures({ agentDir, env }));
  return { extensionFactories: toggles.extensionFactories, disabledFeatures: toggles.disabled, unknownDisabledFeatures: toggles.unknown,
    servers, toolSearch, serviceTier, settingsManager: settings, sessionClosing };
}

const runtimeRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Terminal tools the companion does not get: `monitor` watches, and the companion follows other
 * conversations only through the messages they send it (user, "지켜보기도 더하지 말고";
 * harness/prompts/companion/tools.pi.md). Never registered, so tool_search cannot reach it either.
 */
export const COMPANION_WITHHELD_TERMINAL_TOOLS = Object.freeze(["monitor"]);

/** `pi` as an extension sees it, without the tools named in `withheld`. */
export function withoutTools(pi, withheld) {
  const hidden = new Set(withheld);
  return new Proxy(pi, { get(target, key, receiver) {
    if (key === "registerTool") return (tool, ...rest) => (hidden.has(tool?.name) ? undefined : target.registerTool(tool, ...rest));
    if (key === "setActiveTools") return (names, ...rest) => target.setActiveTools(names.filter((name) => !hidden.has(name)), ...rest);
    const value = Reflect.get(target, key, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

// Codemode owns the removed-tool hints; components reach them through the host they register on.
function withRemovedToolHints(componentFactory) {
  return async (pi) => {
    const registerRemovedToolHint = createRemovedToolHintRegistrar(pi);
    const host = new Proxy(pi, { get(target, key, receiver) {
      if (key === "registerRemovedToolHint") return registerRemovedToolHint;
      return Reflect.get(target, key, receiver);
    } });
    await componentFactory(host);
  };
}

/**
 * A task child's extensions: the lead's working tools. What stays with the lead is memory (bound
 * to the lead's identity), team management and Agent (a team member keeps Agent), and the surfaces
 * that serve a person at the lead (remote, titles, slash commands, UI status). The child profile in
 * child-runtime (providers, notes, guards, role prompt, service tier) loads beside this.
 *
 * `sharesParentTools`: an in-process child already receives the lead's registered component tools
 * (lsp) as shared parent tools, so it must not register a second copy.
 */
export function createRubatoChildExtensionFactories({ cwd, agentDir, settingsManager, env = process.env, member = false,
  sharesParentTools = false, createTaskOptions } = {}) {
  if (!cwd || !agentDir) throw new Error("Rubato child requires explicit cwd and agentDir");
  if (member && createTaskOptions === undefined) throw new Error("A team member's Agent needs its task runners");
  const settings = settingsManager ?? SettingsManager.create(cwd, agentDir);
  const servers = createMcpProducerRegistry({ registrationCwd: cwd });
  const toolSearch = new ToolSearchService();
  const components = ["ast-grep", ...(sharesParentTools ? [] : ["lsp"]), ...(member ? ["task"] : [])];
  const patchPolicy = createPatchReadPolicy(agentDir, { child: true });
  const componentFactory = servers.wrapFactory(createRubatoChildComponentExtension({ resolveCwd: () => cwd, env, components,
    ...(createTaskOptions === undefined ? {} : { createTaskOptions }) }), { sourcePath: join(here, "extensions/rubato.js"), registrationCwd: cwd });
  const extensionFactories = [
    { name: "rubato-gpt-apply-patch", factory: (pi) => registerApplyPatchExtension(pi, patchPolicy.canPreview) },
    // Children have no session-link extension. Show the same allocation on skill reads
    // without adding a settings mutation tool or new spawn requirements to their profile.
    { name: "rubato-child-model-guide", factory: (pi) => installModelGuideRuntime(pi, { env, injectionOnly: true }) },
    { name: "rubato-todo", factory: createTodoExtension() },
    { name: "rubato-goal", factory: createGoalExtension({ agentDir, env }) },
    createCompanionAppsFactory(env),
    { name: "rubato-bash-timeout", factory: createBashTimeoutExtension() },
    { name: "rubato-gui-command-guard", factory: createGuiCommandGuardExtension() },
    { name: "terminal", factory: (pi) => terminal(pi, { createSettingsManager: () => settings }) },
    { name: "media-tools", factory: (pi) => mediaTools(pi, { cwd, env, createSettingsManager: () => settings }) },
    { name: "codemode", factory: (pi) => codemode(pi) },
    { name: "tool-search", factory: createToolSearchExtension(toolSearch) },
    { name: "rubato-components", factory: withRemovedToolHints(componentFactory) },
    { name: "mcp", factory: sessionMcpFactory({ agentDir, servers, toolSearchService: toolSearch }, cwd, env) },
  ];
  // A feature the user turned off stays off in the lead's children too.
  return applyFeatureToggles(extensionFactories, readDisabledFeatures({ agentDir, env })).extensionFactories;
}

/**
 * The task runners of a stock session, lead or team member. Every RPC child boots child-rpc-entry
 * (the child extensions above) with the child profile; an in-process child shares this session's
 * ModelRuntime and gets the same child extensions in-process.
 */
export function createStockTaskRunnerFactories({ agentDir, modelRuntime, createTaskRunnerFactories, env = process.env }) {
  const rpcSpawnRuntime = createPiRpcSpawnRuntime({ rpcEntry: resolveStockRpcEntry({ root: runtimeRoot }), parentEnv: env });
  const stockChildProfile = resolvePiChildProviderProfile({ root: runtimeRoot, agentDir, includeContextNotes: true,
    includeGuards: true, includeRolePrompt: true });
  // An in-process child runs in this process, so it would read this process's role (a member's
  // owner/verifier). Whoever spawns it, a task child is an agent.
  const childEnv = { ...env, RUBATO_PI_ROLE: "agent" };
  return createTaskRunnerFactories({ rpcSpawnRuntime, stockChildProfile, stockModelRuntime: modelRuntime, env,
    resolveModelGuide: () => resolveLiveModelGuide({ env }),
    createInProcessSession: async (options) => {
      // The factory list is per child. An unset tier must not pass serviceTier, or every
      // in-process child would load the extension the parent profile deliberately omits.
      const serviceTier = options.serviceTier;
      const childAgentDir = options.agentDir ?? agentDir;
      return createStockChildInProcessSession(options, {
        createAgentSession,
        DefaultResourceLoader,
        extensionFactories: [
          ...await loadPiChildInProcessFactories({ root: runtimeRoot, agentDir: childAgentDir, settingsManager: options.settingsManager,
            propagateEnv: false, env: childEnv, ...(serviceTier === undefined ? {} : { serviceTier }) }),
          ...createRubatoChildExtensionFactories({ cwd: options.cwd, agentDir: childAgentDir, settingsManager: options.settingsManager,
            env: childEnv, sharesParentTools: true }),
        ],
      });
    } });
}
