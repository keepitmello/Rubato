// The system prompt is a property of the session, not of the run that happened to
// start with a user prompt.
//
// pi 1.10 emits before_agent_start for both user and custom triggers. That hook can
// override one run's prompt, but a composed role prompt must also cover continuations
// and be stable across wake-ups, or the provider loses the cached prefix.
//
// Here the prompt is composed from the `system_prompt` extension event on every provider
// request, from the session's current prompt options, whatever started the run. The
// composition is a pure function of session state, so every request sees the same text
// until that state changes.
//
// `before_run` is the same idea for the tool loadout: it fires at the start of every run,
// before the first request declares its tools. Readiness waits (MCP attach) and
// model-gated tool syncs belong there, not on `before_agent_start`. A session reopened
// by a wake used to send its first request without the MCP tools and with look_at /
// read_video gated on the wrong model, then flip back one request later — two full
// misses on every lane without native tool additions (2026-09-21..23: 30 resets).
//
// The projection keeps the transcript's tool history in place. Stock collapses every
// system message into the head, so a tool activated mid-session moved into the leading
// tool list and rewrote the prefix ahead of the whole history — even on lanes that load
// later tools natively (Anthropic `tool_addition`, Codex `additional_tools`). The head now
// carries the tools the first system message declared; later system messages keep their
// `toolsAdded`/`toolsRemoved` and drop their text, which the composed prompt already
// renders. Replaying the result yields the same current tools, and a lane that cannot take
// mid-conversation system messages still collapses it in the provider.
//
// A custom message sent with `triggerTurn: false` while a run streams (the loop guard's
// notice, a compaction hook's context) is held until the turn's tool results are in. Up to
// 0.86 the running loop built requests from its own context copy, so this feature handed
// held messages to the loop as prepared messages. Since 0.87 every request is built from
// the SessionManager projection and stock's `turn_end` flush appends to the session, so the
// next request of the same run already carries them right after the latest tool results.
// That part was deleted in the 1.0.1 migration; session-prompt.test.mjs pins the behavior.
//
// A session opened with a replacement prompt (pi-server's create `systemPrompt`) carries it
// as a `rubato.system-prompt` entry. That text is the whole system prompt of every request,
// verbatim: no handler composes around it, so no role prose, memory, notes guidance, skills
// listing or project context reaches it. Forks copy the entry with the history.

/** The custom entry holding a session's replacement system prompt (`data.value`). */
export const SYSTEM_PROMPT_REPLACEMENT_ENTRY = "rubato.system-prompt";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as VERSION } from "../../pi-version.mjs";

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[session-prompt:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[session-prompt:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function patch(id, path, preimageSha256, apply) {
  return Object.freeze({ id, packageName: PACKAGE_NAME, version: VERSION, path, preimageSha256, apply });
}

// 0.87 stopped showing system messages to \`context\` handlers. When a handler changes the
// conversation, stock replaces every system message with one replayed head that carries the
// current prompt and ALL current tools. Rubato's context handlers change messages on most
// requests (large tool output previews, history-notes markers, image normalization), so a tool that
// tool_search loaded mid-session moved into the leading tool list and the provider prefix
// changed from token 0 (audit 2026-10-03, checks/collapse.mjs). This puts each system
// message back in front of the conversation message it preceded. A returned message is matched
// to the one it came from by identity, else by a forward search for the same role, timestamp
// and call id (handlers rewrite content through \`{ ...message, content }\` copies, and
// history-notes also inserts reminders, so lengths differ), else by position when the length
// is unchanged. Inserted messages match nothing and stay where the handler put them. A system
// message whose follower was
// dropped goes before the next surviving one, so the replayed tool state is unchanged. Only
// a reordering handler falls back to stock's single head.
export function patchRunnerSystemSlots(source) {
  return replaceOnce(
    source,
    `function restoreSystemMessages(current, visible, returned) {
    if (sameMessages(returned, visible))
        return current;
    const head = getCurrentSystemMessage(current);`,
    `function restoreSystemMessagesInPlace(current, visible, returned) {
    const groups = visible.map(() => []);
    const lead = [];
    const tail = [];
    let next = 0;
    for (const message of current) {
        if (message.role !== "system") {
            next++;
            continue;
        }
        if (next === 0)
            lead.push(message);
        else if (next < visible.length)
            groups[next].push(message);
        else
            tail.push(message);
    }
    const indexOf = new Map(visible.map((message, index) => [message, index]));
    const positional = returned.length === visible.length;
    const keyOf = (message) => \`\${message?.role}\\u0000\${message?.timestamp ?? ""}\\u0000\${message?.toolCallId ?? ""}\\u0000\${message?.customType ?? ""}\`;
    const keys = visible.map(keyOf);
    const out = [...lead];
    let emitted = 0;
    let searchFrom = 0;
    for (let index = 0; index < returned.length; index++) {
        const message = returned[index];
        let anchor = indexOf.get(message);
        if (anchor === undefined) {
            const key = keyOf(message);
            for (let candidate = searchFrom; candidate < keys.length; candidate++) {
                if (keys[candidate] === key) {
                    anchor = candidate;
                    break;
                }
            }
        }
        if (anchor === undefined && positional)
            anchor = index;
        if (anchor !== undefined)
            searchFrom = anchor + 1;
        if (anchor !== undefined) {
            if (anchor < emitted)
                return undefined;
            for (; emitted <= anchor; emitted++)
                out.push(...groups[emitted]);
        }
        out.push(message);
    }
    for (; emitted < groups.length; emitted++)
        out.push(...groups[emitted]);
    out.push(...tail);
    return out;
}
function restoreSystemMessages(current, visible, returned) {
    if (sameMessages(returned, visible))
        return current;
    const inPlace = restoreSystemMessagesInPlace(current, visible, returned);
    if (inPlace)
        return inPlace;
    const head = getCurrentSystemMessage(current);`,
    "context-system-slots",
  );
}

// Reuse stock discovery without reloading extensions or mutating a shared loader. Resolve
// local skill additions/removals too; a list of yesterday's SKILL.md paths is insufficient.
export function patchResourceLoader(source) {
  const start = "        const agentsFiles = {";
  const end = "        this.agentsFiles = resolvedAgentsFiles.agentsFiles;";
  const body = source.slice(source.indexOf(start), source.indexOf(end));
  if (!body.startsWith(start) || !body.includes("loadProjectContextFiles(")) {
    throw new Error("[session-prompt:context-files] missing stock context loader");
  }
  let next = replaceOnce(source, body + end, "        this.agentsFiles = this.readContextFiles();", "load-context-files");
  next = replaceOnce(next, "        const cliEnabledSkills = getEnabledPaths(cliExtensionPaths.skills);",
    `        const cliEnabledSkills = getEnabledPaths(cliExtensionPaths.skills);
        this.rubatoCliSkills = cliEnabledSkills;`, "cli-skills");
  next = replaceOnce(next, "    updateSkillsFromPaths(skillPaths, metadataByPath) {",
    `    updateSkillsFromPaths(skillPaths, metadataByPath) {
        const result = this.readSkillsFromPaths(skillPaths, metadataByPath);
        this.skills = result.skills;
        this.skillDiagnostics = result.diagnostics;
    }
    readSkillsFromPaths(skillPaths, metadataByPath) {`, "read-skills");
  next = replaceOnce(next, "        this.skills = resolvedSkills.skills.map((skill) => ({",
    "        const skills = resolvedSkills.skills.map((skill) => ({", "local-skills");
  next = replaceOnce(next, "        this.skillDiagnostics = resolvedSkills.diagnostics;",
    "        return { skills, diagnostics: resolvedSkills.diagnostics };", "skill-result");
  return replaceOnce(next, "    getAgentsFiles() {", `    readContextFiles() {
${body}        return resolvedAgentsFiles.agentsFiles;
    }
    async readWindowResources() {
        const metadata = new Map(this.resourceMetadataByPath);
        const paths = [...this.rubatoCliSkills];
        if (!this.noSkills) {
            // Never install a missing package as a side effect of compaction.
            const resolved = await this.packageManager.resolve(() => "skip");
            for (const resource of resolved.skills) {
                if (!resource.enabled) continue;
                metadata.set(resource.path, resource.metadata);
                paths.push(this.mapSkillPath(resource, metadata));
            }
        }
        const skillPaths = this.mergePaths(this.mergePaths(paths, this.additionalSkillPaths),
            [...this.extensionSkillSourceInfos.keys()]);
        return { contextFiles: this.readContextFiles(), skills: this.readSkillsFromPaths(skillPaths, metadata).skills };
    }
    getAgentsFiles() {`, "read-context-files");
}

export function patchRunner(source) {
  return replaceOnce(
    source,
    `    async emitResourcesDiscover(cwd, reason) {`,
    `    /**
     * Compose the session system prompt. Handlers chain like \`before_agent_start\`:
     * each sees the text so far and may return \`{ systemPrompt }\` to replace it.
     * Returns undefined when no handler changed the rendered prompt.
     */
    async emitSystemPrompt(systemPromptOptions, readWindowResources) {
        const options = normalizeBuildSystemPromptOptions(systemPromptOptions);
        // Select the files before rendering so static rules see the same paths as the model.
        const ctx = Object.defineProperties({}, Object.getOwnPropertyDescriptors(this.createContext()));
        let project;
        for (const { handlers } of snapshotEventHandlers(this.extensions, "project_context")) {
            for (const handler of handlers) {
                project = await handler({ type: "project_context", readWindowResources }, ctx) ?? project;
            }
        }
        if (project?.contextFiles)
            options.contextFiles = project.contextFiles;
        if (project?.skills)
            options.skills = project.skills;
        // basePrompt is the engine rendering before any handler. A handler that rebuilds the
        // prompt from scratch (the Rubato role prompt) uses it to keep what earlier handlers added.
        const basePrompt = buildSystemPrompt(options);
        let current = basePrompt;
        let changed = false;
        ctx.getSystemPrompt = () => {
            this.assertActive();
            return current;
        };
        for (const { ext, handlers } of snapshotEventHandlers(this.extensions, "system_prompt")) {
            for (const handler of handlers) {
                try {
                    const event = { type: "system_prompt", systemPrompt: current, basePrompt, systemPromptOptions: options, project };
                    const result = await handler(event, ctx);
                    if (result && typeof result.systemPrompt === "string") {
                        current = result.systemPrompt;
                        changed = true;
                    }
                }
                catch (err) {
                    const message = err instanceof Error ? err.message : String(err);
                    const stack = err instanceof Error ? err.stack : undefined;
                    this.emitError({
                        extensionPath: ext.path,
                        event: "system_prompt",
                        error: message,
                        stack,
                    });
                    throw err;
                }
            }
        }
        return changed ? current : undefined;
    }
    async emitResourcesDiscover(cwd, reason) {`,
    "runner-emit-system-prompt",
  );
}

export function patchAgentSession(source) {
  let next = replaceOnce(
    source,
    `            const forced = this._runSystemPromptOptions?.forceSystemPrompt;
            if (forced === undefined)
                return transformed;`,
    `            const forced = this._replacedSessionSystemPrompt() ?? this._runSystemPromptOptions?.forceSystemPrompt ?? await this._composeSessionSystemPrompt();
            if (forced === undefined)
                return transformed;`,
    "projection-compose",
  );
  next = replaceOnce(
    next,
    `            const current = getCurrentSystemMessage(transformed);
            const head = {
                role: "system",
                content: forced,
                ...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
                timestamp: current?.timestamp ?? Date.now(),
            };
            return [head, ...transformed.filter((message) => message.role !== "system")];`,
    `            const firstIndex = transformed.findIndex((message) => message.role === "system");
            const first = firstIndex === -1 ? undefined : transformed[firstIndex];
            const head = {
                role: "system",
                content: forced,
                ...(first?.toolsAdded?.length ? { toolsAdded: first.toolsAdded } : {}),
                ...(first?.toolsRemoved?.length ? { toolsRemoved: first.toolsRemoved } : {}),
                timestamp: first?.timestamp ?? Date.now(),
            };
            const rest = [];
            for (let index = 0; index < transformed.length; index++) {
                const message = transformed[index];
                if (message.role !== "system") {
                    rest.push(message);
                    continue;
                }
                if (index === firstIndex)
                    continue;
                // An event in the conversation that reaches the model as a system message (the
                // session link's wake from Rubato's own clock) is not a prompt update; it stays whole.
                if (message.rubatoEvent === true) {
                    rest.push(message);
                    continue;
                }
                if (!message.toolsAdded?.length && !message.toolsRemoved?.length)
                    continue;
                rest.push({
                    role: "system",
                    content: "",
                    ...(message.toolsAdded?.length ? { toolsAdded: message.toolsAdded } : {}),
                    ...(message.toolsRemoved?.length ? { toolsRemoved: message.toolsRemoved } : {}),
                    timestamp: message.timestamp,
                });
            }
            return [head, ...rest];`,
    "projection-tool-history",
  );
  next = replaceOnce(
    next,
    `    /**
     * Restore the active tool loadout declared by the session transcript, if it declares one.
`,
    `    /**
     * The prompt the session was opened with in place of the composed one, read from its
     * \`${SYSTEM_PROMPT_REPLACEMENT_ENTRY}\` entry: the whole system prompt, verbatim.
     */
    _replacedSessionSystemPrompt() {
        const branch = this.sessionManager?.getBranch?.() ?? [];
        for (let index = branch.length - 1; index >= 0; index--) {
            const entry = branch[index];
            if (entry?.type !== "custom" || entry.customType !== ${JSON.stringify(SYSTEM_PROMPT_REPLACEMENT_ENTRY)})
                continue;
            const value = entry.data?.value;
            if (typeof value !== "string")
                return undefined;
            this._composedSystemPrompt = value;
            return value;
        }
        return undefined;
    }
    /**
     * The session's composed prompt for the next request. Every run shape reaches this
     * through the projection, so a wake-started run carries the same prompt as a prompted one.
     */
    async _composeSessionSystemPrompt() {
        const runner = this._extensionRunner;
        if (!runner?.hasHandlers?.("system_prompt"))
            return undefined;
        const base = this._runSystemPromptOptions ?? this._currentBaseSystemPromptOptions();
        const composed = await runner.emitSystemPrompt({ ...base, selectedTools: this.getActiveToolNames() },
            this._resourceLoader.readWindowResources?.bind(this._resourceLoader));
        this._composedSystemPrompt = composed;
        return composed;
    }
    /**
     * Restore the active tool loadout declared by the session transcript, if it declares one.
`,
    "compose-method",
  );
  next = replaceOnce(
    next,
    `    _restoreToolsFromTranscript(modifiers = []) {
        this._pendingToolNames.clear();
        this._restoredToolNames.clear();
        // All system messages on the branch, including those before a compaction. Compaction snapshots
        // are derived from these, so replaying them gives the current loadout.
        const systemMessages = this.sessionManager
            .getBranch()
            .flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
        // No recorded loadout: keep the current tools.
        if (systemMessages.length === 0)
            return;
        // Tools the branch ever added or removed. Removed tools stay inactive.
        const mentioned = new Set(systemMessages
            .flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
            .map((tool) => tool.name));
        // Extension tools the branch never mentioned were registered after it recorded its loadout, so
        // they are activated like newly registered tools. Built-in tools follow \`defaultTools\` instead.
        const newTools = [...this._toolRegistry.keys()].filter((name) => !mentioned.has(name) && !this._baseToolDefinitions.has(name) && this._isActivatedOnRegistration(name));
        // The recorded loadout plus the new tools, with \`--tools +name\`/\`-name\` applied.
        const names = applyToolModifiers([...getCurrentTools(systemMessages).map((tool) => tool.name), ...newTools], modifiers);
        // Recorded tools that are not registered yet, such as MCP tools of servers still connecting, are
        // activated when they register. Excluded tools never register, so they are not kept pending.
        this._pendingToolNames = new Set(names.filter((name) => this._isAllowedTool(name)));
        this._restoredToolNames = new Set(applyToolModifiers(getCurrentTools(systemMessages).map((tool) => tool.name), modifiers));
        // Ignores names that are not registered.
        this._setActiveTools(names);
    }`,
    `    _restoreToolsFromTranscript(modifiers = []) {
        this._pendingToolNames.clear();
        this._restoredToolNames.clear();
        // Archived sessions move pre-compaction system messages into read-only segments, leaving the
        // latest compaction's systemMessage snapshot as the canonical loadout base (matching
        // SessionManager.buildContextEntries). Replay from that snapshot when present, while
        // collecting \`mentioned\` across all branch system messages and compaction snapshots.
        const branch = this.sessionManager.getBranch();
        let lastCompactionIdx = -1;
        for (let i = branch.length - 1; i >= 0; i--) {
            if (branch[i]?.type === "compaction" && branch[i].systemMessage?.role === "system") {
                lastCompactionIdx = i;
                break;
            }
        }
        const systemMessages = [];
        if (lastCompactionIdx >= 0) {
            systemMessages.push(branch[lastCompactionIdx].systemMessage);
        }
        for (let i = lastCompactionIdx + 1; i < branch.length; i++) {
            const entry = branch[i];
            if (entry.type === "message" && entry.message.role === "system") {
                systemMessages.push(entry.message);
            }
        }
        // No recorded loadout: keep the current tools.
        if (systemMessages.length === 0)
            return;
        // Tools the branch ever added or removed. Removed tools stay inactive.
        const mentioned = new Set(branch
            .flatMap((entry) => {
                if (entry.type === "message" && entry.message.role === "system")
                    return [entry.message];
                if (entry.type === "compaction" && entry.systemMessage?.role === "system")
                    return [entry.systemMessage];
                return [];
            })
            .flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
            .map((tool) => tool.name));
        // Extension tools the branch never mentioned were registered after it recorded its loadout, so
        // they are activated like newly registered tools. Built-in tools follow \`defaultTools\` instead.
        const newTools = [...this._toolRegistry.keys()].filter((name) => !mentioned.has(name) && !this._baseToolDefinitions.has(name) && this._isActivatedOnRegistration(name));
        // Self-heal archived sessions whose built-in core tools (\`read\`, \`bash\`) were dropped by
        // earlier transcript restores that ignored compaction snapshots. Never re-enable a tool
        // disallowed by \`--tools\`/\`--exclude-tools\` or explicitly removed by \`modifiers\`.
        const restoredBase = getCurrentTools(systemMessages).map((tool) => tool.name);
        const isArchived = branch.some((entry) => entry?.type === "custom" && entry.customType === "rubato.archive");
        const healedBuiltins = isArchived
            ? ["read", "bash"].filter((name) => !restoredBase.includes(name) && this._toolRegistry.has(name) && this._isAllowedTool(name) && this._isActivatable(name) && this._isActivatedOnRegistration(name))
            : [];
        // The recorded loadout plus the new tools, with \`--tools +name\`/\`-name\` applied.
        const names = applyToolModifiers([...restoredBase, ...healedBuiltins, ...newTools], modifiers);
        // Recorded tools that are not registered yet, such as MCP tools of servers still connecting, are
        // activated when they register. Excluded tools never register, so they are not kept pending.
        this._pendingToolNames = new Set(names.filter((name) => this._isAllowedTool(name)));
        this._restoredToolNames = new Set(applyToolModifiers([...restoredBase, ...healedBuiltins], modifiers));
        // Ignores names that are not registered.
        this._setActiveTools(names);
    }`,
    "restore-tools-from-compaction-snapshot",
  );
  next = replaceOnce(
    next,
    `        this._pendingToolNames.clear();
        try {
            await this.agent.prompt(messages);`,
    `        this._pendingToolNames.clear();
        try {
            // Both user and custom triggers have now prepared the run.
            await this._extensionRunner?.emit({ type: "before_run" });
            await this.agent.prompt(messages);`,
    "before-run",
  );
  return replaceOnce(
    next,
    `    get systemPrompt() {
        return buildSystemPrompt({`,
    `    get systemPrompt() {
        const forced = this._replacedSessionSystemPrompt() ?? this._runSystemPromptOptions?.forceSystemPrompt ?? this._composedSystemPrompt;
        if (forced !== undefined)
            return forced;
        return buildSystemPrompt({`,
    "system-prompt-getter",
  );
}

export const patches = Object.freeze([
  patch("session-prompt:core/resource-loader.js", "dist/core/resource-loader.js", "f4d6f61e01e55c0878e5d0a0700c529ba59ad5c55b238efd08af13f118b38af7", patchResourceLoader),
  patch("session-prompt:core/extensions/runner.js", "dist/core/extensions/runner.js", "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b", (source) => patchRequestTransformFailures(patchRunnerSystemSlots(patchRunner(source)))),
  patch("session-prompt:core/agent-session.js", "dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSession),
]);

export const files = Object.freeze([]);
export const sessionPromptFeature = Object.freeze({ id: "session-prompt", patches, files });
export const feature = sessionPromptFeature;
export default sessionPromptFeature;

// Retrying after an extension failure must not silently switch from its usual
// projection to stock/raw input. Apply in every context mode, not only notes mode.
export function patchRequestTransformFailures(source) {
  let next = source;
  for (const event of ["context", "context_with_system", "before_provider_request"]) {
    const before = `                        event: "${event}",
                        error: message,
                        stack,
                    });`;
    next = replaceOnce(next, before, `${before}
                    throw err;`, `fail-closed-${event}`);
  }
  return next;
}
