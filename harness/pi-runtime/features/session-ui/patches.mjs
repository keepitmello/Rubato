import { fileURLToPath } from 'node:url';
const agent = '@earendil-works/pi-coding-agent', tui = '@earendil-works/pi-tui';
import { PI_VERSION as version } from "../../pi-version.mjs";
const manifest = [
  [agent, 'dist/modes/interactive/program-resume-reporter.js', '0e4a9425fe656926d31ef7ca8f15dd97d4e7e72144dfdd1610df1cb9300bf452', 6],
  [agent, 'dist/utils/flush-stdout.js', '180a28cddda4ce237b5f6482c9151fa72f2a64f47088e9ec3717eba913b2fd53', 5],
  [agent, 'dist/main.d.ts', 'd453efb8ec8cd64f53ced057ed3c92b1adbb4505fd6f3b3a5b80570e334b4983', 4],
  [agent, 'dist/core/agent-session-runtime.d.ts', '0e9bbc3222962df5d2dd9bdf9ae3232adfecbc8a0102ba1292574b0fedd58c37', 5],
  [agent, 'dist/core/http-dispatcher.d.ts', 'd0a2f111c02c3126178a992a88d4a82b3f2bd99f6ae762a8dbd8336403b0d1e9', 5],
  [agent, 'dist/modes/interactive/interactive-mode.d.ts', '537a47af4e45a38df932ee509bebe936720e4b4c1146377dc704f8287735658a', 6],
  [agent, 'dist/main.js', '4351b7e992e1b55f41c8bfcdb155d7436b3e12db9cad4d0f5e3f8d022f220c43', 4],
  [agent, 'dist/cli/session-picker.js', '2c237743eaa44a51682b7bb31a9c943727c868cd2e191ae20f33d2fb10b22d05', 5],
  [agent, 'dist/cli/file-processor.js', '4946f4e3e193713135a4924982d31c9403190befd421b7be9893d0e5c65055ae', 5],
  [agent, 'dist/cli/startup-ui.js', 'b05b74052ae4ec41908ba4f0878c645cf2c8c487188314a875816975d135748f', 5],
  [agent, 'dist/migrations.js', '8514d2573b028baeba60635498a1c5f129a602abd203ea5c37a63df2eea3fb6b', 4],
  [agent, 'dist/utils/paths.js', '1ec599ce7dc000d4684d66dfe0a1a17159fd8fcf04261a1c8aab5c33cb856043', 5],
  [agent, 'dist/core/agent-session-runtime.js', 'd80e3db0cb1b9d51f49ea1a0e6409c2608082c2c1973fc5bd8834ff660732107', 5],
  [agent, 'dist/core/session-manager.js', 'df73493eb63a0309db2bb1a080c5e8ccd6ab1196db787de058bc9bf2c575cef8', 5],
  [agent, 'dist/core/http-dispatcher.js', 'f9aa2c81b0a5958ffba6368506f24c9b202904c234ada19494cdc9c4a1d0e97b', 5],
  [agent, 'dist/core/model-runtime.js', 'e1fda34a4e82e1062442b7bda82d8cf7d443cbf4a8a05d5d7a1b7bfa3111f0f5', 5],
  [agent, 'dist/core/resolve-config-value.js', '8c4b3f7d9305d7bdd54e1e036f93f8e6520b991b8e7b68bd9bf759c90b058886', 5],
  [agent, 'dist/core/output-guard.js', 'e860db94650c57e07582c300983671737bf9e796682193b498f75e3dd72e9024', 5],
  [agent, 'dist/modes/print-mode.js', '8cb15a868520ecc391c2ff426ff10fc992949cf402db6bfd739878afe02298ad', 5],
  [agent, 'dist/modes/rpc/rpc-mode.js', 'ac22c3fc51f351427a575a703706bc72a191271d736fdd213c55a7e4ca50e20e', 6],
  [agent, 'dist/modes/interactive/interactive-mode.js', '68afc9835bcebaf433b56222ac8ee5f6405312140b4bf13576c56a0ba786607f', 6],
  [agent, 'dist/modes/interactive/theme/theme.js', '7bd38c95978644387b95cb864e7d4826a3f7e8e7ba0f7c3dc6917a54c5f55497', 7],
  [agent, 'dist/modes/interactive/external-editor.js', 'c434b823460c516b84bd8b26caaad840f82f3afefeceba0be5ce90ba99ae95f8', 6],
  [agent, 'dist/utils/clipboard.js', '827e4cd774a522ffa6d2ccb74c0ca912614c49f1470c1a438bd51d4f7b3b6eef', 5],
  [agent, 'dist/utils/shell.js', 'f5f6faae864413571da1afdae91325b0307decc53d08c9cc6fa2e3941a28a660', 5],
  [agent, 'dist/core/agent-session.js', 'a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f', 5],
  [tui, 'dist/keys.js', '4682464c38e80897a200562219d2fbd25d6d373cdca751ce282eccd6cd80eb95', 4],
  [tui, 'dist/terminal.js', '9c20cce6eecc0f2b386d805b7b8a4de532c27451c0b46098a9d5f96d51f46461', 4],
  [tui, 'dist/keybindings.js', 'ba6cc18783005dd8e0146af56185012f57a49924879b0452d81c206e5ce08450', 4],
  [tui, 'dist/terminal-image.js', 'bf79a35af08aefc4a39b217aaaca96acbb555f066b2ac8b3466b539d52444e66', 4],
];
// Last column: how many `../` lead from the patched file to the stage root, where
// rubato-features/ lives. npm hoists pi-tui next to pi-coding-agent since 1.0, so
// its dist/ files sit four levels down (0.86.1 nested it under pi-coding-agent: seven).
function once(source, before, after) {
  if (!source.includes(before) || source.indexOf(before) !== source.lastIndexOf(before)) throw new Error(`session-ui anchor mismatch: ${before}`);
  return source.replace(before, after);
}
// These are pinned module variables, not arbitrary identifiers: declaration
// removal fails on drift and tests compile and exercise every rewritten module.
function scoped(source, declarations) {
  for (const [name, declaration] of declarations) {
    source = once(source, declaration, '');
    source = source.replaceAll(new RegExp(`\\b${name}\\b`, 'g'), `uiState().${name}`);
  }
  return source;
}
export const patches = manifest.map(([packageName, path, preimageSha256, depth]) => ({
  id: path, packageName, path, preimageSha256, version,
  apply(source) {
    if (source.includes('session-ui/context.mjs')) throw new Error('session-ui anchor mismatch: already patched');
    const imports = `import { uiState, uiScope, uiProcess as process, uiConsole as console, bindUiCallback, bindUiContext, exitUiProcess } from "${'../'.repeat(depth)}rubato-features/session-ui/context.mjs";\n`;
    let next = source;
    if (path === 'dist/core/model-runtime.js') {
      next = once(next, ' createModels, getOpenCodeSessionHeaders,', ' defaultProviderAuthContext, createModels, getOpenCodeSessionHeaders,');
      next = once(next, 'this.models = createModels({ credentials, modelsStore });', `const context = defaultProviderAuthContext();
        const env = uiScope()?.env;
        const authContext = env ? { ...context, async env(name) {
            const value = env[name]; return typeof value === "string" && value.trim() ? value : undefined;
        } } : context;
        this.models = createModels({ credentials, modelsStore, authContext });`);
      next = once(next, '    async prepareRequest(model, options) {',
        '    async prepareRequest(model, options) {\n        if (uiScope()) options = { ...options, env: { ...process.env, ...options?.env } };');
    }
    if (path === 'dist/core/resolve-config-value.js') {
      next = scoped(next, [['commandResultCache', 'const commandResultCache = new Map();']]);
      // Git Bash transports the command in the environment on Windows. Keep it alongside the scoped env.
      next = once(next, '[SHELL_COMMAND_ENV_VAR]: command } : undefined,',
        '[SHELL_COMMAND_ENV_VAR]: command } : process.env,\n            cwd: process.cwd(),');
      next = once(next, 'const output = execSync(command, {',
        'const output = execSync(command, {\n            env: process.env, cwd: process.cwd(),');
    }
    if (path === 'dist/core/session-manager.js') {
      const check = '\n        const writer = uiScope()?.getSessionWriter?.(this.sessionFile, this.sessionId);\n        if (writer && writer !== this) throw new Error("Session file already has a live engine writer");';
      next = once(next, '    _rewriteFile() {', '    _rewriteFile() {' + check);
      next = once(next, '    _persist(entry) {', '    _persist(entry) {' + check);
      next = once(next, '    appendSessionInfo(name) {', '    appendSessionInfo(name) {\n        const writer = uiScope()?.getSessionWriter?.(this.sessionFile, this.sessionId);\n        if (writer && writer !== this) return writer.appendSessionInfo(name);');
    }
    if (path.endsWith('.d.ts')) {
      if (path === 'dist/main.d.ts') next = once(next, 'export interface MainOptions {', `export interface MainOptions {
    createRuntimeHost?: (factory: import("./core/agent-session-runtime.ts").CreateAgentSessionRuntimeFactory,
        initial: Parameters<import("./core/agent-session-runtime.ts").CreateAgentSessionRuntimeFactory>[0]) => Promise<import("./core/agent-session-runtime.ts").AgentSessionRuntime>;
    onInteractiveMode?: (mode: import("./modes/interactive/interactive-mode.ts").InteractiveMode) => void;
    configureHttp?: (settings: SettingsManager) => void | Promise<void>;`);
      if (path === 'dist/modes/interactive/interactive-mode.d.ts') next = once(next, 'export interface InteractiveModeOptions {',
        'export interface InteractiveModeOptions {\n    hosted?: boolean;');
      if (path === 'dist/core/http-dispatcher.d.ts') next += '\nexport declare function releaseScopedHttpDispatcher(): Promise<void>;\n';
      if (path === 'dist/core/agent-session-runtime.d.ts') {
        next = once(next, 'export declare class AgentSessionRuntime {', `export interface PresentationLifecycle {
    beforeSwitch(info: { reason: string; targetSessionFile?: string; invalidate(): void }): void | Promise<void>;
    dispose(invalidate: () => void): Promise<void>;
    beforeImport?(file: string): Promise<string | undefined>;
}
export declare class AgentSessionRuntime {
    readonly lifecycle?: PresentationLifecycle;`);
        next = once(next, '_modelFallbackMessage?: string);', '_modelFallbackMessage?: string, lifecycle?: PresentationLifecycle);');
      }
      return '// session-ui/context.mjs hosted presentation types\n' + next;
    }
    if (path === 'dist/core/output-guard.js') next = scoped(next, [
      ['stdoutTakeoverState', 'let stdoutTakeoverState;'],
      ['rawStdoutWriteTail', 'let rawStdoutWriteTail = Promise.resolve();'],
    ]);
    if (path === 'dist/modes/print-mode.js') next = once(next, 'await session.bindExtensions({',
      'await session.bindExtensions({\n            presentationOnly: Boolean(runtimeHost.lifecycle),');
    if (path === 'dist/modes/rpc/rpc-mode.js') {
      next = next.replaceAll('process.exit(', 'return process.exit(');
      next = once(next, '    return new Promise(() => { });', '    return new Promise(resolve => { uiScope()?.onClose(resolve); });');
      if (next.includes('            presentationOnly,')) next = once(next, '            presentationOnly,', '            presentationOnly: presentationOnly || Boolean(runtimeHost.lifecycle),');
      else next = once(next, 'await session.bindExtensions({', 'await session.bindExtensions({\n            presentationOnly: Boolean(runtimeHost.lifecycle),');
      next = once(next, '        shuttingDown = true;\n        unsubscribe?.();',
        '        shuttingDown = true;\n        if (uiScope()) for (const pending of pendingExtensionRequests.values()) pending.resolve({ cancelled: true });\n        unsubscribe?.();');
    }
    if (path === 'dist/core/http-dispatcher.js') {
      next = once(next, 'let installedGlobalFetch;', `let installedGlobalFetch;
const scopedDispatchers = new Map();
export async function releaseScopedHttpDispatcher() {
    const state = uiScope()?.state;
    const previous = state?.httpEntry;
    if (!previous) return;
    state.httpEntry = undefined; state.httpDispatcher = undefined;
    if (--previous.references === 0) {
        scopedDispatchers.delete(previous.key);
        await previous.dispatcher.close();
    }
}`);
      next = once(next, '    const dispatcher = withUndiciErrorListener(new undici.EnvHttpProxyAgent({', `    const scopedEnv = uiScope() ? {
        httpProxy: process.env.http_proxy ?? process.env.HTTP_PROXY ?? "",
        httpsProxy: process.env.https_proxy ?? process.env.HTTPS_PROXY ?? "",
        noProxy: process.env.no_proxy ?? process.env.NO_PROXY ?? "",
    } : undefined;
    const key = JSON.stringify([normalizedTimeoutMs, scopedEnv]);
    if (uiScope()?.state.httpEntry?.key === key) return;
    if (uiScope()?.state.httpEntry) void releaseScopedHttpDispatcher().catch(() => {});
    const cached = uiScope() && scopedDispatchers.get(key);
    if (cached) {
        cached.references++; uiState().httpEntry = cached; uiState().httpDispatcher = cached.dispatcher;
        return;
    }
    const dispatcher = withUndiciErrorListener(new undici.EnvHttpProxyAgent({
        ...scopedEnv,`);
      next = once(next, '    undici.setGlobalDispatcher(dispatcher);', `    if (uiScope()) {
        const entry = { key, dispatcher, references: 1 };
        scopedDispatchers.set(key, entry); uiState().httpEntry = entry; uiState().httpDispatcher = dispatcher;
    } else undici.setGlobalDispatcher(dispatcher);`);
      next = once(next, '        installedGlobalFetch = globalThis.fetch;', `        const nativeFetch = globalThis.fetch;
        globalThis.fetch = (input, init) => {
            const dispatcher = init?.dispatcher ?? uiScope()?.state.httpDispatcher;
            return nativeFetch(input, dispatcher ? { ...init, dispatcher } : init);
        };
        installedGlobalFetch = globalThis.fetch;`);
    }
    if (path === 'dist/core/agent-session-runtime.js') {
      next = once(next, 'constructor(_session, _services, createRuntime, _diagnostics = [], _modelFallbackMessage) {',
        'constructor(_session, _services, createRuntime, _diagnostics = [], _modelFallbackMessage, lifecycle) {\n        this.lifecycle = lifecycle;');
      next = once(next, '    async teardownCurrent(reason, targetSessionFile) {',
        '    async teardownCurrent(reason, targetSessionFile) {\n        if (this.lifecycle) return this.lifecycle.beforeSwitch({ reason, targetSessionFile, invalidate: () => this.beforeSessionInvalidate?.() });');
      // A hosting server reclaims a runtime (idle unload, server stop) without the user quitting;
      // it passes its own shutdown reason so the original cleanup order stays intact.
      next = once(next, '    async dispose() {',
        '    async dispose(reason = "quit") {\n        if (this.lifecycle) return this.lifecycle.dispose(() => this.beforeSessionInvalidate?.());');
      next = once(next, '            type: "session_shutdown",\n            reason: "quit",', '            type: "session_shutdown",\n            reason,');
      next = once(next, '        const sessionDir = this.session.sessionManager.getSessionDir();\n        if (!existsSync(sessionDir)) {',
        '        const existing = await this.lifecycle?.beforeImport?.(resolvedPath);\n        if (existing) return this.switchSession(existing, { cwdOverride });\n        const sessionDir = this.session.sessionManager.getSessionDir();\n        if (!existsSync(sessionDir)) {');
      next = once(next, '        const sessionManager = this.session.sessionManager;',
        '        const sessionManager = this.lifecycle\n            ? SessionManager.inMemory(this.cwd, undefined, structuredClone([this.session.sessionManager.getHeader(), ...this.session.sessionManager.getEntries()]))\n            : this.session.sessionManager;');
    }
    if (path === 'dist/main.js') {
      next = once(next, 'takeProgramResumeToken();', 'takeProgramResumeToken(process.env);');
      next = next.replaceAll('process.exit(', 'exitUiProcess(');
      next = once(next, 'const runtime = await createAgentSessionRuntime(createRuntime, {', 'const runtime = await (options?.createRuntimeHost ?? createAgentSessionRuntime)(createRuntime, {');
      next = once(next, '        sessionManager.appendSessionInfo(name);', '        if (!options?.createRuntimeHost) sessionManager.appendSessionInfo(name);');
      next = once(next, '    const { services, session, modelFallbackMessage } = runtime;',
        '    const { services, session, modelFallbackMessage } = runtime;\n    if (options?.createRuntimeHost && parsed.name !== undefined) session.sessionManager.appendSessionInfo(normalizeSessionName(parsed.name));');
      next = once(next, 'const interactiveMode = new InteractiveMode(runtime, {', 'const interactiveMode = new InteractiveMode(runtime, {\n            hosted: Boolean(options?.createRuntimeHost),');
      next = once(next, '        if (startupBenchmark) {', '        options?.onInteractiveMode?.(interactiveMode);\n        if (startupBenchmark) {');
      // Keep canonical argument/selection/migration/trust policy. The engine
      // alone owns process-wide HTTP setup.
      next = once(next, '    applyHttpProxySettings(bootstrapSettingsManager.getGlobalSettings().httpProxy);\n    configureHttpDispatcher();',
        '    if (options?.configureHttp) await options.configureHttp(bootstrapSettingsManager);\n    else { applyHttpProxySettings(bootstrapSettingsManager.getGlobalSettings().httpProxy); configureHttpDispatcher(); }');
      next = once(next, '    setCapabilityOverrides(settingsManager.getTerminalCapabilityOverrides());\n    applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);\n    configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());',
        '    setCapabilityOverrides(settingsManager.getTerminalCapabilityOverrides());\n    if (options?.configureHttp) await options.configureHttp(settingsManager);\n    else { applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy); configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs()); }');
    }
    if (path === 'dist/cli/file-processor.js') next = next.replaceAll('process.exit(', 'exitUiProcess(');
    if (path === 'dist/cli/session-picker.js') {
      if (next.includes('const finish = (value) => {')) {
        next = once(next, '            selector.disposePaging();\n            void stopUi().then(() => process.exit(0));',
          '            if (uiScope()) return finish(null);\n            selector.disposePaging();\n            void stopUi().then(() => process.exit(0));');
        next = once(next, '        let resolved = false;', '        let resolved = false;\n        const detachClose = uiScope()?.onClose(() => finish(null));');
        next = once(next, '            resolved = true;', '            detachClose?.();\n            resolved = true;');
      } else {
        next = once(next, '            void stopUi().then(() => process.exit(0));', '            if (uiScope()) cancel(); else void stopUi().then(() => process.exit(0));');
        next = once(next, '        let resolved = false;', `        let resolved = false;
        const cancel = () => {
            if (resolved) return;
            detachClose?.();
            resolved = true;
            void stopUi().then(() => resolve(null));
        };
        const detachClose = uiScope()?.onClose(cancel);`);
        next = next.replaceAll('                resolved = true;', '                detachClose?.();\n                resolved = true;');
      }
    }
    if (path === 'dist/cli/startup-ui.js') {
      const anchor = '        let settled = false;';
      if (next.split(anchor).length !== 4) throw new Error('session-ui startup close anchors');
      next = next.replaceAll(anchor, anchor + '\n        const detachClose = uiScope()?.onClose(() => { void finish(undefined); });');
      next = next.replaceAll('            settled = true;', '            detachClose?.();\n            settled = true;');
    }
    if (path.endsWith('/theme.js')) {
      next = scoped(next, [
        ...['currentThemeName', 'themeWatcher', 'themeReloadTimer', 'onThemeChangeCallback', 'cachedHighlightThemeFor', 'cachedCliHighlightTheme']
          .map(name => [name, `let ${name};`]),
        ['registeredThemes', 'const registeredThemes = new Map();'],
        // 1.0 keeps the colors a terminal reported (OSC 10/11/4 replies, mode 2031) in module
        // variables. Each hosted presentation is its own terminal, so they live in its scope.
        ['terminalColors', 'let terminalColors = {};'],
        ['terminalColorsPending', 'let terminalColorsPending = false;'],
        ['terminalColorScheme', 'let terminalColorScheme;'],
      ]);
      next = once(next, 'const t = globalThis[THEME_KEY];', 'const t = uiScope() ? uiState().theme : globalThis[THEME_KEY];');
      next = once(next, 'function setGlobalTheme(t) {', 'function setGlobalTheme(t) {\n    if (uiScope()) { uiState().theme = t; return; }');
    }
    if (path === 'dist/keys.js') next = scoped(next, [['_kittyProtocolActive', 'let _kittyProtocolActive = false;'], ['_lastEventType', 'let _lastEventType = "press";']]);
    if (path === 'dist/keybindings.js') next = scoped(next, [['globalKeybindings', 'let globalKeybindings = null;']]);
    if (path === 'dist/terminal-image.js') {
      next = scoped(next, [
        ['cachedCapabilities', 'let cachedCapabilities = null;'], ['capabilityOverrides', 'let capabilityOverrides = {};'],
        ['kittyImageMetadata', 'const kittyImageMetadata = new Map();'], ['maxKittyImageRows', 'let maxKittyImageRows = 0;'],
        ['kittyTransmissionGeneration', 'let kittyTransmissionGeneration = 0;'],
      ]);
      // The image sizing functions also have a LOCAL parameter with this name.
      next = once(next, 'let cellDimensions = { widthPx: 9, heightPx: 18 };', '');
      next = once(next, 'return cellDimensions;', 'return uiState().cellDimensions;');
      next = once(next, 'cellDimensions = dims;', 'uiState().cellDimensions = dims;');
    }
    if (path === 'dist/utils/shell.js') next = scoped(next, [['trackedDetachedChildPids', 'const trackedDetachedChildPids = new Set();']]);
    if (path.endsWith('/external-editor.js')) next = once(next, 'export async function editInExternalEditor(options) {',
      'export async function editInExternalEditor(options) {\n    if (uiScope()?.edit) return uiScope().edit(options);');
    if (path.endsWith('/interactive-mode.js')) {
      // remote-surface 가 `bindStockUiHost(this, this.createExtensionUIContext())` 호출을 먼저 넣는다.
      // 그게 없으면(단독 적용, 또는 remote-surface 없이 스테이징) 붙일 자리가 없으므로 건너뛰는 것이
      // 맞다 — compaction:anthropic-server-params 의 providerNative 조기 반환과 같은 성질이다.
      // 카탈로그의 session-ui.requires 가 remote-surface 를 앞세우므로 합성 경로에서는 반드시 참이지만,
      // 순서가 뒤집히면 이 가드가 **조용히** 거짓이 되어 hosted 배선이 꺼진 후보가 나온다.
      // 그 회귀는 session-ui.test.mjs 의 합성 단언이 잡는다 — 여기서 조용해도 거기서는 시끄럽다.
      if (next.includes('bindStockUiHost(')) next = once(next, 'bindStockUiHost(this, this.createExtensionUIContext())',
        'bindStockUiHost(this, this.createExtensionUIContext(), { env: process.env, onClose: uiScope()?.onClose, run: uiScope()?.run })');
      next = next.replaceAll('process.exit(', 'return process.exit(');
      next = once(next, 'await this.session.bindExtensions({', 'await this.session.bindExtensions({\n            presentationOnly: this.options.hosted === true,');
      next = once(next, '// Main interactive loop\n        while (true) {\n            const userInput = await this.getUserInput();',
        '// Main interactive loop\n        while (!this.isShuttingDown) {\n            const userInput = await this.getUserInput();\n            if (this.isShuttingDown) break;');
      // Hiding a dialog does not settle the promise awaited by its tool. This
      // must work even when the optional remote-control factory is inactive.
      next = once(next, '    resetExtensionUI() {\n',
        '    resetExtensionUI() {\n        for (const close of [...(this.rubatoCustomClosers ?? [])]) close(undefined);\n');
      next = once(next, '            for (const dialog of this.extensionDialogs) {\n                dialog.component.dispose?.();',
        '            for (const { component } of [...this.extensionDialogs].reverse()) {\n                component.onCancelCallback();');
      next = once(next, '            const close = (result) => {\n                if (closed)\n                    return;\n                closed = true;',
        '            const close = (result) => {\n                if (closed)\n                    return;\n                closed = true;\n                this.rubatoCustomClosers.delete(close);');
      next = once(next, '            Promise.resolve(factory(this.ui, theme, this.keybindings, close))',
        '            (this.rubatoCustomClosers ??= new Set()).add(close);\n            Promise.resolve().then(() => factory(this.ui, theme, this.keybindings, close))');
      next = once(next, '                .then((c) => {\n                if (closed)\n                    return;\n                component = c;',
        '                .then((c) => {\n                if (closed) { c?.dispose?.(); return; }\n                component = c;');
      next = once(next, '                .catch((err) => {\n                if (closed)\n                    return;\n                if (!isOverlay)',
        '                .catch((err) => {\n                if (closed)\n                    return;\n                closed = true;\n                this.rubatoCustomClosers.delete(close);\n                if (!isOverlay)');
    }
    if (path === 'dist/core/agent-session.js') {
      next = once(next, '        this._extensionsBound = true;\n        this._applyExtensionBindings(this._extensionRunner);',
        '        this._extensionsBound = true;\n        this._applyExtensionBindings(this._extensionRunner);\n        await this._extensionRunner.emit({ type: "rubato.presentation.bind" });');
      next = once(next, '    async bindExtensions(bindings) {', `    async bindExtensions(bindings) {
        if (bindings.presentationOnly) {
            this._extensionAbortHandler = bindings.abortHandler;
            this._extensionShutdownHandler = bindings.shutdownHandler;
            this._extensionErrorListener = bindings.onError;
            if (bindings.uiContext === undefined) this._extensionUIContext = undefined;
        }`);
      next = once(next, '    subscribe(listener) {\n        this._eventListeners.push(listener);',
        '    subscribe(listener) {\n        listener = bindUiCallback(listener);\n        this._eventListeners.push(listener);');
      next = once(next, 'this._extensionUIContext = bindings.uiContext;', 'this._extensionUIContext = bindUiContext(bindings.uiContext, this._extensionUIContext);');
      next = once(next, 'this._extensionCommandContextActions = bindings.commandContextActions;', 'this._extensionCommandContextActions = bindUiContext(bindings.commandContextActions);');
    }
    return imports + next;
  },
}));
export const files = [{ target: 'runtime', version, path: 'rubato-features/session-ui/context.mjs',
  sourcePath: fileURLToPath(new URL('./context.mjs', import.meta.url)) }];
