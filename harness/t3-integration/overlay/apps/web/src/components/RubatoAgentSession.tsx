/**
 * One child agent's conversation, opened from a row of the Agents panel, drawn by the same
 * timeline as the thread itself (rubatoAgentTimeline.ts), with the thread composer's look at
 * the bottom (RubatoPanelComposer.tsx) to stop it or tell it something. The conversation is
 * read from the agent's own session file (src/agents/transcript.mjs), so a finished agent of a
 * thread that is not running can still be read. Its immediate parent owns live controls.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isReasoningSelect, selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import { ThreadId, type EnvironmentId, type ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities, formatModelSlugName } from "@t3tools/shared/model";
import {
  AGY_CHILD_MODEL_SLUGS,
  agentModelRunner,
  agyChildEffortLevels,
  clampAgentEffortForModel,
  isAgentControlWorking,
  normalizeAgentModelForRunner,
  type AgentRunnerFamily,
} from "@t3tools/shared/rubatoAgentTranscript";

import type { LegendListRef } from "@legendapp/list/react";
import { ArrowLeft } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { useTheme } from "~/hooks/useTheme";
import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import { getAppModelOptionsForInstance } from "../modelSelection";
import { deriveProviderInstanceEntries } from "../providerInstances";
import { subscribeUiLanguage, uiLanguage, uiText } from "../rubatoI18n";
import { useEnvironmentProviders } from "../state/environments";
import {
  messageAgent,
  readAgentTranscript,
  setAgentModel,
  stopAgent,
  withWriting,
  type AgentControlState,
  type AgentTarget,
  type AgentTranscriptItem,
} from "../state/rubatoAgents";
import { ComposerEffortColumn, describeComposerEffort } from "./chat/ComposerModelEffort";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { ProviderModelPicker } from "./chat/ProviderModelPicker";
import { NestedAgentCardContext, RubatoSpawnRow } from "./chat/RubatoSpawnRow";
import type { TraitsSelectionInput } from "./chat/TraitsPicker";
import { AgentSessionHeader } from "./RubatoAgentsPanel";
import { memberLaunchAgent, type RubatoSubagent } from "./rubatoAgentPanelModel";
import { isLive } from "./rubatoAgentStatus";
import { RubatoPanelComposer } from "./RubatoPanelComposer";
import { agentTimeline } from "./rubatoAgentTimeline";
import { EFFORT_LABEL } from "./settings/RubatoEffortSettings.logic";

/** How often a working agent's conversation, and the message it is writing, is read again. */
export const LIVE_REFRESH_MS = 1_000;
export const IDLE_REFRESH_MS = 6_000;
/**
 * After an agent settles, when its conversation is read again: its last message can land in the
 * file a moment after the settle is reported, and a single read then missed the final answer.
 */
export const SETTLE_REREADS_MS = [1_500, 4_000] as const;

interface TranscriptState {
  /** The target this state was read for; another target starts from EMPTY. */
  readonly key: string;
  /** What the session file holds. */
  readonly fileItems: ReadonlyArray<AgentTranscriptItem>;
  /** The file's items and the message being written. */
  readonly items: ReadonlyArray<AgentTranscriptItem>;
  readonly version: string;
  readonly found: boolean;
  readonly controllable: boolean;
  readonly control?: AgentControlState | undefined;
  readonly loaded: boolean;
  readonly error: string | null;
}

const EMPTY: TranscriptState = {
  key: "",
  fileItems: [],
  items: [],
  version: "",
  found: false,
  controllable: false,
  loaded: false,
  error: null,
};

/**
 * Reads the transcript once, then every LIVE_REFRESH_MS while the agent works, with the message
 * it is writing. Keep checking at a lower rate after settling: a parent can wake it remotely.
 */
export function useAgentTranscript(target: AgentTarget | null, live: boolean, revision: string) {
  const [state, setState] = useState<TranscriptState>(EMPTY);
  const key = target
    ? `${target.environmentId}|${target.threadId}|${target.cwd}|${target.taskId}`
    : "";
  const transcript = state.key === key ? state : EMPTY;
  const working = isAgentControlWorking(transcript.control) ?? live;
  const targetRef = useRef({ key, target, working });
  targetRef.current = { key, target, working };
  // A late poll must not replace a newer answer or a confirmed model switch.
  const sequence = useRef(0);
  const applied = useRef(0);
  // The version last read, for the target it was read for.
  const heldRef = useRef({ key: "", version: "" });

  const refresh = useCallback(async () => {
    const { key: asked, target: current, working } = targetRef.current;
    if (!current) return;
    const request = ++sequence.current;
    try {
      const held = heldRef.current.key === asked ? heldRef.current.version : undefined;
      const answer = await readAgentTranscript(current, held, working);
      if (targetRef.current.key !== asked || request < applied.current) return;
      applied.current = request;
      heldRef.current = { key: asked, version: answer.version };
      setState((previous) => {
        const fileItems =
          answer.unchanged && previous.key === asked ? previous.fileItems : (answer.items ?? []);
        return {
          key: asked,
          fileItems,
          items: withWriting(fileItems, answer.writing),
          version: answer.version,
          found: answer.found,
          controllable: answer.controllable,
          control: answer.control,
          loaded: true,
          error: null,
        };
      });
    } catch (error) {
      if (targetRef.current.key !== asked || request < applied.current) return;
      setState((previous) => ({
        ...(previous.key === asked ? previous : EMPTY),
        key: asked,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, []);

  useEffect(() => {
    if (!key) return;
    void refresh();
    const id = setInterval(() => void refresh(), working ? LIVE_REFRESH_MS : IDLE_REFRESH_MS);
    const timers = working ? [] : SETTLE_REREADS_MS.map((delay) => setTimeout(() => void refresh(), delay));
    return () => {
      clearInterval(id);
      timers.forEach(clearTimeout);
    };
  }, [key, working, revision, refresh]);

  function applyControl(control: AgentControlState) {
    if (targetRef.current.key !== key) return;
    applied.current = ++sequence.current;
    setState((previous) => previous.key === key ? { ...previous, control } : previous);
  }
  return { ...transcript, refresh, applyControl, working };
}

const NO_TURN_DIFFS: never[] = [];
const NO_RUNS: never[] = [];
const ignore = () => undefined;
const ignoreAsync = async () => undefined;

/** Where there is no conversation to draw, why. */
function AgentSessionNotice({ children, error = false }: { children: string; error?: boolean }) {
  return (
    <p
      className={
        error
          ? "m-auto max-w-72 p-6 text-center text-sm text-destructive-foreground"
          : "m-auto max-w-72 p-6 text-center text-sm text-muted-foreground"
      }
    >
      {children}
    </p>
  );
}

// A child keeps its AGY account. The lead's per-account routes are not separate choices,
// and the child's effort range can differ from the lead's on the very same model.
export function agentModelChoices(
  runner: AgentRunnerFamily,
  models: readonly ServerProviderModel[],
): readonly ServerProviderModel[] {
  if (runner === "agy") {
    return AGY_CHILD_MODEL_SLUGS.map((slug) => ({
      slug,
      name: formatModelSlugName(slug.slice("agy/".length)),
      isCustom: false,
      capabilities: createModelCapabilities({
        optionDescriptors: [{
          id: "reasoningEffort",
          type: "select",
          role: "reasoning",
          label: "Reasoning",
          options: agyChildEffortLevels(slug).map((id) => ({ id, label: EFFORT_LABEL[id] })),
        }],
      }),
    }));
  }
  return models
    .filter(({ slug }) => normalizeAgentModelForRunner(slug, runner) !== null)
    .map((model) => ({
      ...model,
      capabilities: createModelCapabilities({
        optionDescriptors: model.capabilities?.optionDescriptors?.filter(isReasoningSelect) ?? [],
      }),
    }));
}

function agentReasoning(models: readonly ServerProviderModel[], slug: string) {
  return models.find((item) => item.slug === slug)?.capabilities?.optionDescriptors?.find(isReasoningSelect);
}

export function agentModelSwitch(
  models: readonly ServerProviderModel[],
  runner: AgentRunnerFamily,
  selected: string,
  slug: string,
  effort: string | null | undefined,
) {
  const model = normalizeAgentModelForRunner(slug, runner);
  if (!model || model === selected) return null;
  const descriptor = agentReasoning(models, model);
  const levels = descriptor ? selectableProviderOptionChoices(descriptor).map(({ id }) => id) : undefined;
  return { model, effort: clampAgentEffortForModel(model, effort ?? undefined, levels) };
}

function RubatoAgentModelPicker({
  environmentId, runner, model, effort, disabled, saving, onChange,
}: {
  environmentId: EnvironmentId;
  runner: AgentRunnerFamily;
  model: string;
  effort: string | null | undefined;
  disabled: boolean;
  saving: boolean;
  onChange: (model: string, effort?: string) => void;
}) {
  const providers = useEnvironmentProviders().get(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const selected = normalizeAgentModelForRunner(model, runner) ?? model;
  const catalogue = useMemo(() => {
    // Use the actual environment snapshot. Machine defaults can hide a project-enabled
    // provider even though this agent is already running on it.
    const entries = deriveProviderInstanceEntries(providers ?? []);
    const provider = entries.find((entry) => entry.driverKind === "rubato-pi")
      ?? (runner === "agy" ? entries.find((entry) => entry.driverKind === "antigravity") : null);
    if (!provider) return null;
    const models = agentModelChoices(runner, provider.models);
    const entry = { ...provider, models };
    // Filter after applying preferences too: custom entries can add account routes back.
    const options = runner === "agy" ? models
      : getAppModelOptionsForInstance(settings, entry, selected, { keepHiddenSelection: true })
          .filter(({ slug }) => normalizeAgentModelForRunner(slug, runner) !== null);
    return { entry, options };
  }, [providers, settings, runner, selected]);
  if (!catalogue) return null;
  const { entry, options } = catalogue;
  const descriptor = agentReasoning(entry.models, selected);
  const traits: TraitsSelectionInput | null = descriptor ? {
    provider: entry.driverKind,
    instanceId: entry.instanceId,
    models: entry.models,
    model: selected,
    modelOptions: effort ? [{ id: descriptor.id, value: effort }] : [],
    allowPromptInjectedEffort: false,
    // An explicit writer keeps this selection out of the lead's composer draft.
    onModelOptionsChange(next) {
      const value = next?.find((option) => option.id === descriptor.id)?.value;
      if (!disabled && typeof value === "string" && value !== effort &&
          descriptor.options.some((option) => option.id === value)) onChange(selected, value);
    },
  } : null;
  const { suffix, detail } = describeComposerEffort(traits, "label", "sm");
  return (
    <ProviderModelPicker
      environmentId={environmentId}
      activeInstanceId={entry.instanceId}
      model={selected}
      lockedProvider={entry.driverKind}
      instanceEntries={[entry]}
      modelOptionsByInstance={new Map([[entry.instanceId, options]])}
      disabled={disabled}
      triggerClassName="max-w-full sm:max-w-full"
      triggerSuffix={saving ? <Spinner className="size-3.5" /> : suffix ?? effort}
      triggerDetail={detail ?? effort ?? null}
      effortColumn={<ComposerEffortColumn traits={traits} />}
      onInstanceModelChange={(_, slug) => {
        if (disabled) return;
        const next = agentModelSwitch(entry.models, runner, selected, slug, effort);
        if (next) onChange(next.model, next.effort);
      }}
    />
  );
}

export function RubatoAgentSession({
  target,
  agent,
  inTeam = false,
  onBack,
  childrenById,
  backLabel = "Back to agents",
}: {
  /** Null when the thread has no directory to read from. */
  target: AgentTarget | null;
  agent: RubatoSubagent;
  inTeam?: boolean;
  onBack: () => void;
  childrenById?: ReadonlyMap<string, RubatoSubagent> | undefined;
  backLabel?: string;
}) {
  const transcript = useAgentTranscript(target, isLive(agent.status), `${agent.status}|${agent.updatedAt}`);
  const { control, working } = transcript;
  const canControl = target !== null && (control?.controllable ?? transcript.controllable);
  const model = control?.model ?? agent.model;
  const runner = control?.runner ?? agentModelRunner(model);
  const pending = Boolean(control?.pendingModel || control?.pendingEffort);
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"stop" | "send" | "model" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const { resolvedTheme } = useTheme();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const taskId = target?.taskId ?? "";
  const timeline = useMemo(
    () => agentTimeline(transcript.items, { taskId, live: working }),
    [transcript.items, taskId, working],
  );
  // Links resolve against the thread the agent works for; its scroll position is its own.
  const threadKey = target
    ? scopedThreadKey({
        environmentId: target.environmentId,
        threadId: ThreadId.make(target.threadId),
      })
    : "";

  const run = async (action: "stop" | "send" | { model: string; effort?: string | undefined }) => {
    if (!target || !canControl || busy) return;
    const message = draft.trim();
    if (action === "send" && !message) return;
    setBusy(typeof action === "string" ? action : "model");
    setActionError(null);
    try {
      if (typeof action !== "string") {
        if (!runner || !model || control?.canSetModel === false) return;
        const result = await setAgentModel(target, action.model, action.effort);
        // Older endpoints may return just the accepted choice. Keep the current model in
        // the header until a queued switch actually takes effect.
        if (result.control && (!result.pending || result.control.pendingModel)) {
          transcript.applyControl(result.control);
        } else {
          const current = result.control ?? control;
          const effort = result.effort ?? action.effort;
          const activeEffort = result.pending ? (current ? current.effort : agent.effort) : effort;
          transcript.applyControl({
            runner, model: result.pending ? (current?.model ?? model) : result.model,
            status: current?.status ?? agent.status,
            controllable: current?.controllable ?? true,
            canSetModel: current?.canSetModel ?? true,
            ...(activeEffort ? { effort: activeEffort } : {}),
            ...(result.pending ? { pendingModel: result.model } : {}),
            ...(result.pending && effort ? { pendingEffort: effort } : {}),
          });
        }
        return;
      }
      if (action === "stop") await stopAgent(target);
      else {
        await messageAgent(target, message);
        setDraft((value) => value === draft ? "" : value);
      }
      await transcript.refresh();
      if (action === "send") void listRef.current?.scrollToEnd({ animated: true });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const [opened, setOpened] = useState<RubatoSubagent | null>(null);
  const childFor = useCallback((id: string) => {
    const launch = timeline.launches.get(id);
    if (!launch) return null;
    const current = childrenById?.get(id);
    return current ?? memberLaunchAgent(launch);
  }, [childrenById, timeline.launches]);
  const renderCard = useCallback((id: string) => {
    const agent = childFor(id);
    return agent ? (
      <div className="my-1" data-rubato-grouped-card="">
        <RubatoSpawnRow spawn={{ kind: "agent", agent }} onOpen={() => setOpened(agent)} />
      </div>
    ) : null;
  }, [childFor]);
  const child = opened && (childFor(opened.id) ?? opened);

  return (
    <>
      {child && target ? (
        <RubatoAgentSession
          key={child.id}
          target={{ ...target, taskId: child.id }}
          agent={child}
          childrenById={childrenById}
          backLabel="Back to member conversation"
          onBack={() => setOpened(null)}
        />
      ) : null}
      <div className={child ? "hidden" : "flex h-full min-h-0 flex-col"}>
        <div className="flex shrink-0 items-start gap-1 border-b-[0.5px] border-border/60 px-1.5 py-1">
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={backLabel}
            onClick={onBack}
            className="shrink-0"
          >
            <ArrowLeft aria-hidden />
          </Button>
          <div className="min-w-0 flex-1">
            <AgentSessionHeader agent={agent} inTeam={inTeam} control={control} />
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {!target ? (
            <AgentSessionNotice>This thread has no folder to read the agent from.</AgentSessionNotice>
          ) : transcript.error && transcript.items.length === 0 ? (
            <AgentSessionNotice error>{transcript.error}</AgentSessionNotice>
          ) : !transcript.loaded ? (
            <AgentSessionNotice>Loading the conversation…</AgentSessionNotice>
          ) : !transcript.found || transcript.items.length === 0 ? (
            <AgentSessionNotice>
              {working ? "Starting. Nothing recorded yet." : "This agent left no conversation to show."}
            </AgentSessionNotice>
          ) : (
            <NestedAgentCardContext.Provider value={renderCard}>
              <MessagesTimeline
                listRef={listRef}
                timelineEntries={timeline.entries}
                latestRun={timeline.latestRun}
                runningRunId={timeline.runningRunId}
                isWorking={working}
                activeTurnStartedAt={timeline.activeTurnStartedAt}
                turnDiffSummaries={NO_TURN_DIFFS}
                routeThreadKey={threadKey}
                displayThreadKey={`${threadKey}:agent:${target.taskId}`}
                activeThreadEnvironmentId={target.environmentId}
                markdownCwd={target.cwd}
                workspaceRoot={target.cwd}
                resolvedTheme={resolvedTheme}
                timestampFormat={timestampFormat}
                runs={NO_RUNS}
                supportsConversationRollback={false}
                isRevertingCheckpoint={false}
                onOpenThread={ignore}
                onForkFromRun={ignoreAsync}
                onRevertToTurnCount={ignore}
                onImageExpand={ignore}
                anchorMessageId={null}
                onAnchorReady={ignore}
                onAnchorSizeChanged={ignore}
                contentInsetEndAdjustment={0}
                emptyPlaceholderInset={0}
                liveFollowEnabled
                onIsAtEndChange={ignore}
              />
            </NestedAgentCardContext.Provider>
          )}
        </div>
        {canControl && target ? (
          <RubatoPanelComposer
            value={draft}
            onChange={setDraft}
            onSend={() => void run("send")}
            onStop={() => void run("stop")}
            placeholder={uiText(working ? "Tell this agent something…" : "Continue this agent…")}
            ariaLabel={uiText("Message to this agent")}
            controls={runner && model && control?.canSetModel !== false ? (
              <RubatoAgentModelPicker
                environmentId={target.environmentId}
                runner={runner}
                model={control?.pendingModel ?? model}
                effort={control?.pendingEffort ?? (control ? control.effort : agent.effort)}
                disabled={busy !== null}
                saving={busy === "model"}
                onChange={(model, effort) => void run({ model, effort })}
              />
            ) : null}
            hint={pending
              ? <span role="status">{uiText("Model change will apply after the current turn.")}</span>
              : uiText("The parent conversation sees a note of what you send.")}
            error={actionError}
            running={working}
            sending={busy === "send"}
            canSend={busy === null}
          />
        ) : transcript.loaded && !canControl ? (
          <footer className="shrink-0 border-t-[0.5px] border-border/60 px-4 py-3 text-xs text-muted-foreground">
            {uiText("The conversation that started this agent has ended; read only.")}
          </footer>
        ) : null}
      </div>
    </>
  );
}
