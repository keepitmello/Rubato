// @effect-diagnostics nodeBuiltinImport:off
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2Command,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it, vi } from "vite-plus/test";

import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { resolveCustomAgyAgentPrompt } from "../provider/session-prompts.mjs";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import {
  mapServerLegacyAgySelection,
  normalizeDispatchCommandForLegacyAgy,
  normalizeLaunchInputForLegacyAgy,
  normalizeSendInputForLegacyAgy,
  prepareCustomAgentPromptOnBridge,
} from "./RubatoLegacyAgyMigration.ts";

const id = (value: string) => ProviderInstanceId.make(value);

const serverSettingsFixture = {
  providerInstances: {
    rubato: {
      driver: ProviderDriverKind.make("rubato-pi"),
      displayName: "Rubato",
      enabled: true,
      environment: [],
      config: {},
    },
    "agy-rubato-lead-sub2": {
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "main",
      enabled: true,
      environment: [
        { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead", sensitive: false },
        { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1", sensitive: false },
      ],
      config: { binaryPath: "" },
    },
    "agy-rubato-lead-sub": {
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity [sub]",
      enabled: true,
      environment: [
        { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead", sensitive: false },
        { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1", sensitive: false },
      ],
      config: { binaryPath: "/usr/local/bin/agy" },
    },
    "agy-rubato-lead-sub-helena": {
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "헬레나",
      enabled: true,
      environment: [
        { name: "RUBATO_LOCAL_AGY_AGENT", value: "헬레나", sensitive: false },
        { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1", sensitive: false },
        { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub", sensitive: false },
      ],
      config: { binaryPath: "/usr/local/bin/agy" },
    },
    "antigravity-plain": {
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Plain AGY",
      enabled: true,
      environment: [],
      config: {},
    },
  },
  rubatoAccountNames: {
    "agy-rubato-lead-sub": "sub",
  },
};

const rubatoSnapshot = {
  instanceId: id("rubato"),
  driver: ProviderDriverKind.make("rubato-pi"),
  enabled: true,
  models: [
    {
      slug: "agy/main/gemini-4-neon",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            type: "select",
            options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
          },
        ],
      },
    },
    {
      slug: "agy/sub/gemini-4-neon",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            type: "select",
            options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
          },
        ],
      },
    },
  ],
} as unknown as ServerProvider;

const makeServerLayer = (threadStoredSelection?: ModelSelection) =>
  Layer.mergeAll(
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(serverSettingsFixture as never),
    }),
    Layer.mock(ProviderInstanceRegistry)({
      listInstances: Effect.succeed([
        {
          instanceId: id("rubato"),
          driverKind: ProviderDriverKind.make("rubato-pi"),
          snapshot: { getSnapshot: Effect.succeed(rubatoSnapshot) },
        } as never,
      ]),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadRecords: () =>
        Effect.succeed({
          thread: {
            modelSelection: threadStoredSelection ?? {
              instanceId: id("agy-rubato-lead-sub2"),
              model: "gemini-4-neon",
              options: [{ id: "thought_level", value: "medium" }],
            },
          },
        } as never),
    }),
  );

describe("RubatoLegacyAgyMigration", () => {
  it("maps legacy local-AGY selections onto rubato-pi and preserves non-local Antigravity", () => {
    const mapped = mapServerLegacyAgySelection(
      {
        instanceId: id("agy-rubato-lead-sub-helena"),
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "high" }],
      },
      { settings: serverSettingsFixture as never, providers: [rubatoSnapshot] },
    );
    expect(mapped).toEqual({
      selection: {
        instanceId: id("rubato"),
        model: "agy/sub/gemini-4-neon",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      sourceInstanceId: id("agy-rubato-lead-sub-helena"),
      customAgent: "헬레나",
    });

    expect(
      mapServerLegacyAgySelection(
        { instanceId: id("antigravity-plain"), model: "gemini-4-neon" },
        { settings: serverSettingsFixture as never, providers: [rubatoSnapshot] },
      ),
    ).toBeNull();
  });

  it("resolves custom agy agent frontmatter/body prompts and falls back cleanly when missing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "rubato-legacy-agy-prompt-"));
    try {
      const promptsDir = path.join(root, "prompts");
      const agentsDir = path.join(root, "agents");
      await mkdir(promptsDir, { recursive: true });
      await mkdir(agentsDir, { recursive: true });
      await writeFile(
        path.join(agentsDir, "helena.md"),
        "---\nname: 헬레나\nmainAgent: true\n---\nYou are Helena.\n",
        "utf8",
      );
      const places = { folder: promptsDir, extras: [], agyAgentsDir: agentsDir };

      // Matches YAML frontmatter name ("헬레나") and strips frontmatter.
      const byName = await resolveCustomAgyAgentPrompt("헬레나", places);
      expect(byName).toMatchObject({ label: "헬레나", text: "You are Helena.\n" });

      // Matches filename stem ("helena").
      const byStem = await resolveCustomAgyAgentPrompt("helena", places);
      expect(byStem).toMatchObject({ label: "헬레나", text: "You are Helena.\n" });

      // Ignores rubato-lead and missing agent files cleanly without throwing.
      expect(await resolveCustomAgyAgentPrompt("rubato-lead", places)).toBeNull();
      expect(await resolveCustomAgyAgentPrompt("deleted-agent", places)).toBeNull();

      const prepareSessionPrompt = vi.fn(async () => ({ label: "헬레나" }));
      const bridge = { hasSession: () => false, prepareSessionPrompt };
      const prepared = await prepareCustomAgentPromptOnBridge({
        bridge,
        threadId: "thread-helena",
        customAgent: "헬레나",
        promptPlaces: places,
      });
      expect(prepared).toBe(true);
      expect(prepareSessionPrompt).toHaveBeenCalledWith("thread-helena", {
        text: "You are Helena.\n",
        label: "헬레나",
      });

      // Saved per-thread /system-prompt wins over custom agent prompt.
      prepareSessionPrompt.mockClear();
      const preparedSaved = await prepareCustomAgentPromptOnBridge({
        bridge,
        threadId: "thread-saved",
        savedPrompt: { text: "Custom thread prompt", label: "My Prompt" },
        customAgent: "헬레나",
        promptPlaces: places,
      });
      expect(preparedSaved).toBe(true);
      expect(prepareSessionPrompt).toHaveBeenCalledWith("thread-saved", {
        text: "Custom thread prompt",
        label: "My Prompt",
      });

      // Missing custom agent file falls back cleanly without calling prepareSessionPrompt or throwing.
      prepareSessionPrompt.mockClear();
      const missing = await prepareCustomAgentPromptOnBridge({
        bridge,
        threadId: "thread-missing",
        customAgent: "gone-agent",
        promptPlaces: places,
      });
      expect(missing).toBe(false);
      expect(prepareSessionPrompt).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rewrites older-client message.dispatch, thread.model-selection.set, sendToThread, and launchThread onto rubato-pi", async () => {
    const layer = makeServerLayer();

    // 1. Older client sends explicit local-AGY modelSelection on message.dispatch
    const explicitDispatch = await Effect.runPromise(
      normalizeDispatchCommandForLegacyAgy({
        type: "message.dispatch",
        commandId: CommandId.make("cmd-1"),
        threadId: ThreadId.make("thread-1"),
        messageId: MessageId.make("msg-1"),
        text: "continue",
        attachments: [],
        modelSelection: {
          instanceId: id("agy-rubato-lead-sub2"),
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "medium" }],
        },
        dispatchMode: { type: "start_immediately" },
      } as unknown as OrchestrationV2Command).pipe(Effect.provide(layer)),
    );
    expect((explicitDispatch as { modelSelection?: ModelSelection }).modelSelection).toEqual({
      instanceId: id("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });

    // 2. Client omits modelSelection on a legacy local-AGY thread -> server reads stored selection & migrates it
    const omittedDispatch = await Effect.runPromise(
      normalizeDispatchCommandForLegacyAgy({
        type: "message.dispatch",
        commandId: CommandId.make("cmd-2"),
        threadId: ThreadId.make("thread-2"),
        messageId: MessageId.make("msg-2"),
        text: "continue",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      } as unknown as OrchestrationV2Command).pipe(Effect.provide(layer)),
    );
    expect((omittedDispatch as { modelSelection?: ModelSelection }).modelSelection).toEqual({
      instanceId: id("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });

    // 3. Internal same-provider restart continuation is left untouched
    const internalCont = {
      type: "message.dispatch",
      commandId: CommandId.make("cmd-3"),
      threadId: ThreadId.make("thread-3"),
      messageId: MessageId.make("msg-3"),
      text: "",
      attachments: [],
      restartContinuationOfRunId: RunId.make("run-1"),
      dispatchMode: { type: "start_immediately" },
    } as unknown as OrchestrationV2Command;
    const untouchedCont = await Effect.runPromise(
      normalizeDispatchCommandForLegacyAgy(internalCont).pipe(Effect.provide(layer)),
    );
    expect(untouchedCont).toBe(internalCont);

    // 4. thread.model-selection.set rewrites local-AGY onto rubato-pi
    const setSel = await Effect.runPromise(
      normalizeDispatchCommandForLegacyAgy({
        type: "thread.model-selection.set",
        commandId: CommandId.make("cmd-4"),
        threadId: ThreadId.make("thread-4"),
        modelSelection: {
          instanceId: id("agy-rubato-lead-sub"),
          model: "gemini-4-neon",
        },
      } as unknown as OrchestrationV2Command).pipe(Effect.provide(layer)),
    );
    expect((setSel as { modelSelection?: ModelSelection }).modelSelection).toEqual({
      instanceId: id("rubato"),
      model: "agy/sub/gemini-4-neon",
    });

    // 5. sendToThread and launchThread rewrite local-AGY onto rubato-pi
    const normalizedSend = await Effect.runPromise(
      normalizeSendInputForLegacyAgy({
        projectId: ProjectId.make("proj-1"),
        commandId: CommandId.make("cmd-5"),
        threadId: ThreadId.make("thread-5"),
        messageId: MessageId.make("msg-5"),
        text: "hi",
        attachments: [],
        modelSelection: {
          instanceId: id("agy-rubato-lead-sub2"),
          model: "gemini-4-neon",
        },
        mode: "start",
        createdBy: { type: "user" },
        creationSource: "web",
      } as never).pipe(Effect.provide(layer)),
    );
    expect(normalizedSend.modelSelection).toEqual({
      instanceId: id("rubato"),
      model: "agy/main/gemini-4-neon",
    });

    const normalizedLaunch = await Effect.runPromise(
      normalizeLaunchInputForLegacyAgy({
        projectId: ProjectId.make("proj-1"),
        modelSelection: {
          instanceId: id("agy-rubato-lead-sub-helena"),
          model: "gemini-4-neon",
        },
      } as never).pipe(Effect.provide(layer)),
    );
    expect(normalizedLaunch.modelSelection).toEqual({
      instanceId: id("rubato"),
      model: "agy/sub/gemini-4-neon",
    });
  });
});
