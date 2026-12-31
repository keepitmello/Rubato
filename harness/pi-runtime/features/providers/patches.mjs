import { fileURLToPath } from "node:url";
import { patchOpenAiCodexResponsesAstra, patchTransformMessagesPreserve } from "./astra-codex.mjs";
import { patchEventStreamLocalWork, patchLazyLocalWork } from "./lazy-local-work.mjs";
import { patchVertexServiceAccountJson } from "./google-vertex.mjs";

const PACKAGE_NAME = "@earendil-works/pi-ai";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";

const source = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const ownedFile = (path, sourcePath) => Object.freeze({
  target: "package",
  packageName: PACKAGE_NAME,
  version: PACKAGE_VERSION,
  path,
  sourcePath,
});
const codingAgentFile = (path, sourcePath) => Object.freeze({
  target: "package",
  packageName: "@earendil-works/pi-coding-agent",
  version: PACKAGE_VERSION,
  path,
  sourcePath,
});

function preserveOAuthCredentialEnv(sourceText) {
  const before = '        return { auth: await oauth.toAuth(credential), source: "OAuth" };';
  const after = '        return { auth: await oauth.toAuth(credential), env: credential.env, source: "OAuth" };';
  const first = sourceText.indexOf(before);
  if (first === -1 || sourceText.indexOf(before, first + before.length) !== -1) {
    throw new Error("[providers:oauth-credential-env] expected stock anchor exactly once");
  }
  return sourceText.slice(0, first) + after + sourceText.slice(first + before.length);
}

function replaceOnce(sourceText, before, after, label) {
  const first = sourceText.indexOf(before);
  if (first === -1 || sourceText.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[providers:${label}] expected stock anchor exactly once`);
  }
  return sourceText.slice(0, first) + after + sourceText.slice(first + before.length);
}

function patchTransportErrorCause(sourceText) {
  return 'import { transportErrorMessage } from "../rubato-features/providers/transport-error.mjs";\n'
    + replaceOnce(sourceText, "export function withCauseDetail(error) {", `export function withCauseDetail(error) {
    // Both Anthropic and normalized connection errors use this helper. Never expose socket details.
    if (/^(terminated|fetch failed|connection error\\.?)$/i.test(error.message))
        return transportErrorMessage(error);`, "transport-error-cause");
}

// Rubato's fetch adapter owns the thread beta, prefix, fallback and per-request switch.
// Disable the stock lane before both beta selection and request preparation, even for explicit compat.
function patchAnthropicThreads(sourceText) {
  return replaceOnce(sourceText,
    "const threadSessionId = compat.supportsMessageThreads ? cacheSessionId : undefined;",
    "const threadSessionId = undefined;",
    "anthropic-rubato-threads");
}

// Stock retry classification reads only the error text, so "terminated" after committed
// text or tool output is retried and replays it. Providers and the credential pool mark
// those failures with the prefix owned by auth-pool/classify.mjs; stock must honor it.
// Both the session retry decision and interactive error display go through this function.
function patchRetrySuppression(sourceText) {
  const next = replaceOnce(
    sourceText,
    "function buildProviderErrorPattern(patterns) {",
    'import { TURN_RETRY_SUPPRESSION_PREFIX } from "../rubato-features/providers/auth-pool/classify.mjs";\nfunction buildProviderErrorPattern(patterns) {',
    "retry-suppression-import",
  );
  return replaceOnce(
    next,
    `    const errorMessage = message.errorMessage;
    if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage))`,
    `    const errorMessage = message.errorMessage;
    if (errorMessage.startsWith(TURN_RETRY_SUPPRESSION_PREFIX))
        return false;
    if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage))`,
    "retry-suppression",
  );
}

function patchResolveAuth(sourceText) {
  let next = replaceOnce(
    sourceText,
    'import { ModelsError } from "../utils/models-error.js";\n',
    'import { ModelsError } from "../utils/models-error.js";\nimport { mergeRefreshed, mergeRefreshedSlot, projectSlot } from "../rubato-features/providers/auth-pool/slots.mjs";\n',
    "resolve-pool-import",
  );
  next = replaceOnce(
    next,
    `    const stored = await readCredential(credentials, provider.id, signal);
    if (stored) {
        if (stored.type === "oauth" && provider.auth.oauth) {
            return resolveStoredOAuth(credentials, provider.id, provider.auth.oauth, stored, signal, overrides?.minOAuthValidityMs);
        }`,
    `    const stored = await readCredential(credentials, provider.id, signal);
    const slotName = overrides?.slotName;
    if (slotName !== undefined) {
        const projected = stored === undefined ? undefined : projectSlot(stored, slotName);
        if (!projected) return undefined;
        if (projected.type === "oauth" && provider.auth.oauth) {
            return resolveStoredOAuth(credentials, provider.id, provider.auth.oauth, projected, signal, overrides?.minOAuthValidityMs, slotName);
        }
        if (projected.type === "api_key" && provider.auth.apiKey) {
            const credential = overrides?.env ? { ...projected, env: { ...projected.env, ...overrides.env } } : projected;
            return resolveApiKey(requestAuthContext, provider.auth.apiKey, provider.id, credential, signal);
        }
        return undefined;
    }
    if (stored) {
        if (stored.type === "oauth" && provider.auth.oauth) {
            return resolveStoredOAuth(credentials, provider.id, provider.auth.oauth, stored, signal, overrides?.minOAuthValidityMs);
        }`,
    "resolve-slot-name",
  );
  next = replaceOnce(
    next,
    "async function resolveStoredOAuth(credentials, providerId, oauth, stored, signal, minOAuthValidityMs) {",
    "async function resolveStoredOAuth(credentials, providerId, oauth, stored, signal, minOAuthValidityMs, slotName) {",
    "resolve-oauth-signature",
  );
  next = replaceOnce(
    next,
    "function refreshStoredOAuthCredential(credentials, providerId, oauth, needsRefresh, signal) {",
    "function refreshStoredOAuthCredential(credentials, providerId, oauth, needsRefresh, signal, slotName) {",
    "resolve-refresh-signature",
  );
  // Keep stock's abortable lock wait and non-cancellable token rotation. Project and
  // merge under that same lock, including callers refreshing the default account.
  next = replaceOnce(
    next,
    `            if (current?.type !== "oauth")
                return undefined; // logged out meanwhile
            if (!needsRefresh(current))`,
    `            const view = slotName === undefined ? current : projectSlot(current, slotName);
            if (view?.type !== "oauth")
                return undefined; // logged out meanwhile
            if (!needsRefresh(view))`,
    "resolve-refresh-view",
  );
  next = replaceOnce(
    next,
    "return await oauth.refresh(current, AbortSignal.timeout(DEFAULT_OAUTH_REFRESH_TIMEOUT_MS));",
    `const refreshed = await oauth.refresh(view, AbortSignal.timeout(DEFAULT_OAUTH_REFRESH_TIMEOUT_MS));
                return slotName === undefined ? mergeRefreshed(current, refreshed) : mergeRefreshedSlot(current, slotName, refreshed);`,
    "resolve-oauth-merge",
  );
  next = replaceOnce(
    next,
    `    return post?.type === "oauth" ? post : undefined;`,
    `    const postView = slotName === undefined ? post : projectSlot(post, slotName);
    return postView?.type === "oauth" ? postView : undefined;`,
    "resolve-oauth-post-view",
  );
  next = replaceOnce(
    next,
    "        const post = await refreshStoredOAuthCredential(credentials, providerId, oauth, expiresSoon, signal);",
    `        let post;
        try {
            post = await refreshStoredOAuthCredential(credentials, providerId, oauth, expiresSoon, signal, slotName);
        }
        catch (error) {
            const causeText = error?.cause instanceof Error ? error.cause.message : String(error?.cause ?? "");
            const text = \`\${error?.message ?? ""} \${causeText}\`;
            if (/refresh_token_reused|already been used to generate a new access token/i.test(text)) {
                const latest = await credentials.read(providerId, { signal }).catch(() => undefined);
                if (latest?.type === "oauth" && !latest.accounts?.length && latest.refresh === stored.refresh) {
                    await credentials.delete(providerId, { signal }).catch(() => undefined);
                }
                throw new ModelsError("oauth", \`OAuth refresh failed for \${providerId}: refresh token already used. Run /login \${providerId} again.\`, { cause: error });
            }
            throw error;
        }`,
    "resolve-oauth-reuse",
  );
  return preserveOAuthCredentialEnv(next);
}

function patchModelsLogin(sourceText) {
  let next = replaceOnce(
    sourceText,
    'import { ModelsError, refreshStoredOAuthCredential, resolveProviderAuth, } from "./auth/resolve.js";\n',
    'import { ModelsError, refreshStoredOAuthCredential, resolveProviderAuth, } from "./auth/resolve.js";\nimport { appendLoginSlot, matchingLoginSlot } from "./rubato-features/providers/auth-pool/slots.mjs";\nimport { clearReplacedSlotState, loginIdentityResolver } from "./rubato-features/providers/auth-pool/login-identity.mjs";\n',
    "models-login-import",
  );
  next = replaceOnce(
    next,
    `        const mutation = this.credentials.modify(providerId, async () => {
            mutationStarted = true;
            markMutationStarted?.();
            return credential;
        }, { signal });`,
    `        const identityOf = await loginIdentityResolver(providerId, await this.credentials.read(providerId, { signal }).catch(() => undefined), credential);
        let replacedSlot;
        const mutation = this.credentials.modify(providerId, async (current) => {
            mutationStarted = true;
            markMutationStarted?.();
            replacedSlot = matchingLoginSlot(current, credential, identityOf)?.name;
            return appendLoginSlot(current, credential, identityOf);
        }, { signal });`,
    "models-login-append",
  );
  return replaceOnce(
    next,
    "            await mutation;\n",
    "            await mutation;\n            await clearReplacedSlotState(this.credentials, providerId, replacedSlot).catch(() => { });\n",
    "models-login-clear-replaced",
  );
}

function patchModelRuntimePool(sourceText) {
  let next = replaceOnce(
    sourceText,
    'import { RuntimeCredentials } from "./runtime-credentials.js";\n',
    'import { RuntimeCredentials } from "./runtime-credentials.js";\nimport { streamWithCredentialPool } from "../rubato-features/providers/auth-pool/runtime-pool.mjs";\nimport { applyAvailableModelPolicy } from "../rubato-features/providers/provider-switch.mjs";\n',
    "runtime-pool-import",
  );
  // A provider the user switched off (provider-switch.mjs) leaves the available list that
  // every picker and the Agent/team model lists read. getModel and auth stay as they are,
  // so a session already on that model keeps running.
  next = replaceOnce(
    next,
    `                const available = await this.models.getAvailable(providerId, options);
                if (errorSeq === this.availabilityErrorSeq)
                    this.availabilityError = undefined;
                return available;`,
    `                const available = await this.models.getAvailable(providerId, options);
                if (errorSeq === this.availabilityErrorSeq)
                    this.availabilityError = undefined;
                return applyAvailableModelPolicy(available);`,
    "provider-switch-available",
  );
  next = replaceOnce(
    next,
    `        await this.queueAvailabilityRefresh(options?.signal);
        return this.snapshot.available;
    }
    getAvailableSnapshot() {
        return this.snapshot.available;
    }`,
    `        await this.queueAvailabilityRefresh(options?.signal);
        return applyAvailableModelPolicy(this.snapshot.available);
    }
    getAvailableSnapshot() {
        return applyAvailableModelPolicy(this.snapshot.available);
    }`,
    "provider-switch-snapshot",
  );
  next = replaceOnce(
    next,
    `        const resolution = await this.getAuth(model, {
            apiKey: options?.apiKey,
            env: options?.env,
            signal: options?.signal,
        });`,
    `        const resolution = await this.getAuth(model, {
            apiKey: options?.apiKey,
            env: options?.env,
            signal: options?.signal,
            slotName: options?.slotName,
        });`,
    "runtime-slot-name",
  );
  next = replaceOnce(
    next,
    `    stream(model, context, options) {
        const transcript = normalizeContext(context);
        return lazyStream(model, async () => {
            assertChatModel(model);
            const prepared = await this.prepareRequest(model, options);
            return prepared.provider.stream(prepared.model, transcript, prepared.options);
        }, undefined, options?.signal);
    }`,
    `    stream(model, context, options) {
        const transcript = normalizeContext(context);
        return lazyStream(model, async () => {
            assertChatModel(model);
            return streamWithCredentialPool(this, "stream", model, transcript, options);
        }, undefined, options?.signal);
    }`,
    "runtime-stream-pool",
  );
  // Stock routes virtual models first and then calls streamSimple again with the routed
  // physical model, so only the physical branch (the last lazyStream) goes through the pool.
  next = replaceOnce(
    next,
    `        return lazyStream(model, async () => {
            assertChatModel(model);
            const prepared = await this.prepareRequest(model, options);
            return prepared.provider.streamSimple(prepared.model, transcript, prepared.options);
        }, undefined, options?.signal);
    }
    completeSimple(model, context, options) {`,
    `        return lazyStream(model, async () => {
            assertChatModel(model);
            return streamWithCredentialPool(this, "streamSimple", model, transcript, options);
        }, undefined, options?.signal);
    }
    completeSimple(model, context, options) {`,
    "runtime-stream-simple-pool",
  );
  next = replaceOnce(
    next,
    `    unregisterProvider(providerId) {
        this.extensionProviders.delete(providerId);
        this.nativeExtensionProviders.delete(providerId);
        this.recomposeProvider(providerId);`,
    `    unregisterProvider(providerId) {
        this.extensionProviders.delete(providerId);
        this.nativeExtensionProviders.delete(providerId);
        this.builtins.delete(providerId);
        this.defaultBuiltins.delete(providerId);
        this.recomposeProvider(providerId);`,
    "unregister-drop-builtins",
  );
  return coalesceRegistrationRefresh(next);
}

const REGISTRATION_REFRESH = "        void this.refresh({ allowNetwork: false });\n";
/** How many provider/virtual-model registration paths stock ends with a refresh of its own. */
export const REGISTRATION_REFRESH_SITES = 5;

// Every provider an extension registers or removes started a whole refresh of its own: every
// stored model list read and cloned, then every provider's auth checked. One conversation's
// start ran 51 of them side by side (152 snapshot rebuilds, 100 Keychain processes), 4-7 s on
// the engine's one thread that every open conversation shares (2026-11-02). The snapshot is
// still rebuilt at once on each change; the refresh after a burst of them runs once.
function coalesceRegistrationRefresh(sourceText) {
  const sites = sourceText.split(REGISTRATION_REFRESH).length - 1;
  if (sites !== REGISTRATION_REFRESH_SITES) {
    throw new Error(`[providers:registration-refresh] expected ${REGISTRATION_REFRESH_SITES} stock refresh sites, found ${sites}`);
  }
  const next = sourceText.split(REGISTRATION_REFRESH).join("        this.queueRegistrationRefresh();\n");
  return replaceOnce(
    next,
    "    registerNativeProvider(provider) {\n",
    `    /** One refresh after the registrations of this turn of the event loop, at most one waiting. */
    queueRegistrationRefresh() {
        if (this.registrationRefreshQueued)
            return;
        this.registrationRefreshQueued = true;
        this.registrationRefreshRun = (this.registrationRefreshRun ?? Promise.resolve())
            .then(() => new Promise((resolve) => setImmediate(resolve)))
            .then(() => {
            this.registrationRefreshQueued = false;
            return this.refresh({ allowNetwork: false });
        })
            .catch(() => undefined);
    }
    registerNativeProvider(provider) {
`,
    "registration-refresh-queue",
  );
}

function patchLoaderPendingUnregister(sourceText) {
  let next = replaceOnce(
    sourceText,
    "        pendingProviderRegistrations: [],\n        pendingNativeProviderRegistrations: [],\n",
    "        pendingProviderRegistrations: [],\n        pendingNativeProviderRegistrations: [],\n        pendingProviderUnregistrations: [],\n",
    "loader-pending-unregisters",
  );
  return replaceOnce(
    next,
    `        unregisterProvider: (name) => {
            runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter((r) => r.name !== name);
            runtime.pendingNativeProviderRegistrations = runtime.pendingNativeProviderRegistrations.filter((r) => r.provider.id !== name);
        },`,
    `        unregisterProvider: (name) => {
            runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter((r) => r.name !== name);
            runtime.pendingNativeProviderRegistrations = runtime.pendingNativeProviderRegistrations.filter((r) => r.provider.id !== name);
            runtime.pendingProviderUnregistrations.push(name);
        },`,
    "loader-queue-unregister",
  );
}

function patchRunnerFlushUnregister(sourceText) {
  // Stock flushes pending virtual-model registrations right after native providers; queued
  // unregistrations still run right after provider registrations, as on 0.86.1.
  return replaceOnce(
    sourceText,
    `        this.runtime.pendingNativeProviderRegistrations = [];
        const registerVirtualModel = (definition) => {`,
    `        this.runtime.pendingNativeProviderRegistrations = [];
        for (const name of this.runtime.pendingProviderUnregistrations ?? []) {
            try {
                this.modelRegistry.unregisterProvider(name);
            }
            catch (err) {
                this.emitError({
                    extensionPath: "<providers>",
                    event: "unregister_provider",
                    error: err instanceof Error ? err.message : String(err),
                    stack: err instanceof Error ? err.stack : undefined,
                });
            }
        }
        this.runtime.pendingProviderUnregistrations = [];
        const registerVirtualModel = (definition) => {`,
    "runner-flush-unregister",
  );
}

const rubatoSources = Object.freeze([
  "account-lanes.mjs",
  "anthropic-message-threads.mjs",
  "anthropic-server-compaction-wire.mjs",
  "anthropic-server-compaction.mjs",
  "anthropic-setup-token.mjs",
  "bai-route.mjs",
  "cache-audit.mjs",
  "compaction-guidance.mjs",
  "context-budget.mjs",
  "context-notes/checkpoint.mjs",
  "context-notes/config.mjs",
  "context-notes/engine-gate.mjs",
  "context-notes/history-source.mjs",
  "context-notes/protocol.mjs",
  "context-notes/request-budget.mjs",
  "credential-import.mjs",
  "custom-models.mjs",
  "cursor-grok-fast.mjs",
  "cursor-picker.mjs",
  "cursor-route.mjs",
  "cursor-sdk-route.mjs",
  "gemini-keychain.mjs",
  "gemini-request-count.mjs",
  "keychain-secret.mjs",
  "kiro-route.mjs",
  "measurement-recorder.mjs",
  "mid-conversation-effort.mjs",
  "network-health.mjs",
  "opencode-keychain.mjs",
  "picker-catalog.mjs",
  "process-start.mjs",
  "provider-capabilities.mjs",
  "provider-direct.mjs",
  "provider-ids.mjs",
  "rubato-stream.mjs",
  "speed-analysis.mjs",
  "speed-index-capture.mjs",
  "speed-index-identity.mjs",
  "speed-index-routes.mjs",
  "speed-index-store.mjs",
  "speed-index-tier.mjs",
  "speed-index-v2.mjs",
  "speed-index.mjs",
  "upstream-dispatcher.mjs",
  "vertex-keychain.mjs",
]);

// These are the only Senpi pi-ai runtime files retained. They are the exact
// Cursor provider/HTTP2/protobuf/OAuth closure that stock 0.86.1 does not ship;
// all common model/auth/session helpers continue to resolve from stock pi-ai.
const cursorOwnedTargets = Object.freeze([
  "api/cursor-agent.js",
  "api/cursor-agent.lazy.js",
  "api/cursor-agent/deterministic-id.js",
  "api/cursor-agent/exec-lifecycle.js",
  "api/cursor-agent/exec-modern.js",
  "api/cursor-agent/gen/agent_pb.js",
  "api/cursor-agent/measure.js",
  "api/cursor-agent/pi-args.js",
  "api/cursor-agent/reasoning-params.js",
  "api/cursor-agent/stream-retry.js",
  "api/cursor-conversation-rotation.js",
  "api/cursor-task-args.js",
  "auth/oauth/cursor.js",
  "cursor/catalog-grouping.js",
  "cursor/composer-prompt.js",
  "cursor/cursor-variant-aliases.json",
  "cursor/model-capabilities.js",
  "cursor/selection-descriptor.js",
  "cursor/store-migration.js",
  "providers/cursor.js",
  "utils/block-symbols.js",
]);

// An account row (`claude-opus-5-5-sub2`) sends its base id (runtime-pool wireAccountModel), so
// its answers name the base model. Stock resume lets the newest answer's model win over the last
// `model_change` unless that change is virtual, so a conversation reopened from its transcript
// (an engine wake with no app turn to reselect it) fell back to the primary account: its first
// request missed the account's prompt cache and dropped the thinking signed there. The row now
// holds while the answers after it came from its own base model.
function patchVirtualModelsAccountLane(sourceText) {
  let next = replaceOnce(
    sourceText,
    'import { isModelType, lazyStream, } from "@earendil-works/pi-ai";\n',
    'import { isModelType, lazyStream, } from "@earendil-works/pi-ai";\nimport { wireAccountModel } from "../rubato-features/providers/auth-pool/runtime-pool.mjs";\n',
    "account-lane-import",
  );
  next = replaceOnce(
    next,
    "            return change && model && isVirtualModel(model) ? change : response;",
    "            return change && model && (isVirtualModel(model) || answersAsAccountRow(model, response)) ? change : response;",
    "account-lane-selection",
  );
  return replaceOnce(
    next,
    "//# sourceMappingURL=virtual-models.js.map",
    `/** Rubato: whether a model names an account row (\`…-sub\`, \`…-sub2\`), which sends its base id. */
export function isAccountRow(model) {
    return wireAccountModel(model) !== model;
}
/** Rubato: whether \`response\` is an answer the account row \`model\` sent under its base id. */
function answersAsAccountRow(model, response) {
    const wire = wireAccountModel(model);
    return wire !== model && wire.provider === response.provider && wire.id === response.modelId;
}
//# sourceMappingURL=virtual-models.js.map`,
    "account-lane-helper",
  );
}

// Answers cannot show an account row (they name its base id), so the row has to be on the branch
// as a `model_change`. Stock records a differing selection before a prompt only for virtual models;
// after a tree move the active row (or a move off a row) went unrecorded and the next reopen
// restored whatever the branch said. Rows are recorded the way virtual selections are.
function patchAgentSessionAccountLane(sourceText) {
  let next = replaceOnce(
    sourceText,
    "import { findLatestResponse, getBranchSelection, getVirtualModelState, isVirtualModel, VIRTUAL_MODEL_STATE_ENTRY, } from \"./virtual-models.js\";",
    "import { findLatestResponse, getBranchSelection, getVirtualModelState, isAccountRow, isVirtualModel, VIRTUAL_MODEL_STATE_ENTRY, } from \"./virtual-models.js\";",
    "account-lane-record-import",
  );
  return replaceOnce(
    next,
    `        if (!recorded || (recorded.provider === model.provider && recorded.modelId === model.id))
            return;
        const recordedModel = getModel(recorded.provider, recorded.modelId);
        if (!isVirtualModel(model) && !(recordedModel && isVirtualModel(recordedModel)))
            return;`,
    `        if (!recorded) {
            if (isAccountRow(model))
                this.sessionManager.appendModelChange(model.provider, model.id);
            return;
        }
        if (recorded.provider === model.provider && recorded.modelId === model.id)
            return;
        const recordedModel = getModel(recorded.provider, recorded.modelId);
        if (!isVirtualModel(model) && !(recordedModel && isVirtualModel(recordedModel)) &&
            !isAccountRow(model) && !isAccountRow(recordedModel ?? { provider: recorded.provider, id: recorded.modelId }))
            return;`,
    "account-lane-record",
  );
}

export const patches = Object.freeze([
  Object.freeze({
    id: "providers:auth-resolve-pool",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/auth/resolve.js",
    preimageSha256: "3fcec09018831324d9c7fb02f4aea707e8a9e4fec5a2bdf1b3d84d716fd3091e",
    apply: patchResolveAuth,
  }),
  Object.freeze({
    id: "providers:models-login-append",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/models.js",
    preimageSha256: "9ae4c0e59640369a510d9c88875808db3bf0502719c490848a5f5f0dd5197ee5",
    apply: patchModelsLogin,
  }),
  Object.freeze({
    id: "providers:model-runtime-pool",
    packageName: "@earendil-works/pi-coding-agent",
    version: PACKAGE_VERSION,
    path: "dist/core/model-runtime.js",
    preimageSha256: "e1fda34a4e82e1062442b7bda82d8cf7d443cbf4a8a05d5d7a1b7bfa3111f0f5",
    apply: patchModelRuntimePool,
  }),
  Object.freeze({
    id: "providers:loader-pending-unregister",
    packageName: "@earendil-works/pi-coding-agent",
    version: PACKAGE_VERSION,
    path: "dist/core/extensions/loader.js",
    preimageSha256: "2e70ac3372a837139221b994a99e8430e5ef36efc3dc3b8d21de1fe186bbc461",
    apply: patchLoaderPendingUnregister,
  }),
  Object.freeze({
    id: "providers:virtual-models-account-lane",
    packageName: "@earendil-works/pi-coding-agent",
    version: PACKAGE_VERSION,
    path: "dist/core/virtual-models.js",
    preimageSha256: "83f1a9caa7bcd4cbf1ac84c157b0eeb2d5009f85a7f6f4265383b5e2edc323a5",
    apply: patchVirtualModelsAccountLane,
  }),
  Object.freeze({
    id: "providers:agent-session-account-lane",
    packageName: "@earendil-works/pi-coding-agent",
    version: PACKAGE_VERSION,
    path: "dist/core/agent-session.js",
    preimageSha256: "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f",
    apply: patchAgentSessionAccountLane,
  }),
  Object.freeze({
    id: "providers:runner-flush-unregister",
    packageName: "@earendil-works/pi-coding-agent",
    version: PACKAGE_VERSION,
    path: "dist/core/extensions/runner.js",
    preimageSha256: "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b",
    apply: patchRunnerFlushUnregister,
  }),
  Object.freeze({
    id: "providers:astra-codex-cache-prefix",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/api/openai-codex-responses.js",
    preimageSha256: "8bcfc825f0304c77b2d13c6bbe4502987c75c3e88c53fc87fea07d8f2c6e71ce",
    apply: patchOpenAiCodexResponsesAstra,
  }),
  Object.freeze({
    id: "providers:transform-messages-preserve",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/api/transform-messages.js",
    preimageSha256: "5654d81fdacdf3f3e9ca9eb89c4dfa71b742b852163ecd49ba38307f876db63e",
    apply: patchTransformMessagesPreserve,
  }),
  Object.freeze({
    id: "providers:event-stream-local-work",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/utils/event-stream.js",
    preimageSha256: "fe0d774b75db25ff0149d4267884bc4fd34db82d53c26843758d0eda2467ce65",
    apply: patchEventStreamLocalWork,
  }),
  Object.freeze({
    id: "providers:lazy-local-work",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/api/lazy.js",
    preimageSha256: "8b8cdd13fdc49ff6e1785ecbdc8e20e86206892a18079a4349ca2910afb4d4b4",
    apply: patchLazyLocalWork,
  }),
  Object.freeze({
    id: "providers:retry-suppression",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/utils/retry.js",
    preimageSha256: "63aa19ba9d4ccfea40b329747a5be0ec384b28a678579c393c4f1120dc5caa05",
    apply: patchRetrySuppression,
  }),
  Object.freeze({
    id: "providers:transport-error-cause",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/utils/error-body.js",
    preimageSha256: "801ecb214fdd46b059454c515f09624c3c968eb669722dcec846b79017bd04f2",
    apply: patchTransportErrorCause,
  }),
  Object.freeze({
    id: "providers:anthropic-rubato-threads",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/api/anthropic-messages.js",
    preimageSha256: "88582e72b2243d94ee7483530b60c5c85dbe0e15abdbc3267148f02d6d9712bf",
    apply: patchAnthropicThreads,
  }),
  Object.freeze({
    id: "providers:vertex-service-account-json",
    packageName: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    path: "dist/api/google-vertex.js",
    preimageSha256: "823498a63b69ee5c104826f5798336a9282410447c7e7caaf790054b9342c9da",
    apply: patchVertexServiceAccountJson,
  }),
]);

export const files = Object.freeze([
  ownedFile("dist/rubato-features/providers/extension.mjs", source("./extension.mjs")),
  ownedFile("dist/rubato-features/providers/provider-switch.mjs", source("./provider-switch.mjs")),
  ownedFile("dist/rubato-features/providers/product-model-catalog.mjs", source("../../../../packages/model-core/src/product-model-catalog.mjs")),
  ownedFile("dist/rubato-features/providers/model-label.mjs", source("../../../../packages/model-core/src/model-label.mjs")),
  ownedFile("dist/rubato-features/providers/src/engine-paths.mjs", source("./engine-paths.mjs")),
  ownedFile("dist/rubato-features/providers/cursor-lazy.mjs", source("./cursor-lazy.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/slots.mjs", source("./auth-pool/slots.mjs")),
  ownedFile("dist/rubato-features/providers/transport-error.mjs", source("./transport-error.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/login-identity.mjs", source("./auth-pool/login-identity.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/select.mjs", source("./auth-pool/select.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/env-slots.mjs", source("./auth-pool/env-slots.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/classify.mjs", source("./auth-pool/classify.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/failover.mjs", source("./auth-pool/failover.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/state-store.mjs", source("./auth-pool/state-store.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/rotation-stream.mjs", source("./auth-pool/rotation-stream.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/accounts.mjs", source("./auth-pool/accounts.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/gpt-account.mjs", source("./auth-pool/gpt-account.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/runtime-pool.mjs", source("./auth-pool/runtime-pool.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/affinity.mjs", source("./auth-pool/affinity.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/setup-token-slots.mjs", source("./auth-pool/setup-token-slots.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/multi-account.mjs", source("./auth-pool/multi-account.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/usage-observed.mjs", source("./auth-pool/usage-observed.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/account-lanes.mjs", source("../../../rubato-pi/src/account-lanes.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/quota-select.mjs", source("./auth-pool/quota-select.mjs")),
  ownedFile("dist/rubato-features/providers/auth-pool/quota-usage.mjs", source("./auth-pool/quota-usage.mjs")),
  codingAgentFile("dist/rubato-features/providers/auth-pool/runtime-pool.mjs", source("./auth-pool/coding-agent-runtime-pool.mjs")),
  codingAgentFile("dist/rubato-features/providers/provider-switch.mjs", source("./provider-switch.mjs")),
  codingAgentFile("dist/rubato-features/providers/product-model-catalog.mjs", source("../../../../packages/model-core/src/product-model-catalog.mjs")),
  codingAgentFile("dist/rubato-features/providers/model-label.mjs", source("../../../../packages/model-core/src/model-label.mjs")),
  ownedFile(
    "dist/rubato-features/providers/cursor-event-stream.mjs",
    source("./vendor/pi-ai/utils/event-stream.js"),
  ),
  ownedFile(
    "dist/rubato-features/providers/cursor-read-image.mjs",
    source("../../../rubato-pi/src/transforms/cursor-read-image.mjs"),
  ),
  ownedFile("dist/rubato-features/providers/THIRD_PARTY_NOTICES.md", source("./THIRD_PARTY_NOTICES.md")),
  ownedFile(
    "dist/rubato-features/providers/data/speed-index-baseline-v0.json",
    source("../../../rubato-pi/data/speed-index-baseline-v0.json"),
  ),
  ownedFile(
    "dist/rubato-features/scripts/kiro-setup.sh",
    source("../../../scripts/kiro-setup.sh"),
  ),
  ...rubatoSources.map((path) => ownedFile(
    `dist/rubato-features/providers/src/${path}`,
    source(`../../../rubato-pi/src/${path}`),
  )),
  ...cursorOwnedTargets.map((path) => ownedFile(
    `dist/${path}`,
    source(`./vendor/pi-ai/${path}`),
  )),
]);

export const providersFeature = Object.freeze({
  id: "providers",
  patches,
  files,
});
