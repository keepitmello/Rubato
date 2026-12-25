import {
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FilterIcon,
  FlaskConicalIcon,
  FolderIcon,
  FolderOpenIcon,
  LayersIcon,
  ListIcon,
  MessageSquareIcon,
  MoreVerticalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { readLocalApi } from "../../localApi";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { isRubatoRequestError } from "../../state/rubatoHttp";
import {
  rubatoSchedule,
  type ConditionMode,
  type ConditionTestResult,
  type ScheduledTask,
  type ScheduleKind,
  type SchedulePreview,
  type ScheduleRun,
  type TaskList,
} from "../../state/rubatoSchedule";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { cn } from "../../lib/utils";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import {
  loadRubatoSessionPrompts,
  useRubatoSessionPromptLibrary,
  type SessionPromptEntry,
} from "../chat/RubatoSessionPrompt";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  CONDITION_MODES,
  INTERVAL_PRESETS,
  WEEK,
  conditionInputFromForm,
  conditionStatusText,
  copyFor,
  destinationOf,
  durationLabel,
  emptyForm,
  filterTasks,
  formFieldOf,
  formFromTask,
  formatNextRunLocalized,
  formatScheduleSummary,
  inputFromForm,
  intervalFromPreset,
  intervalPresetLabel,
  intervalPresetValue,
  isQuietConditionSkip,
  lastRunCompactLabel,
  partitionAndGroup,
  reasonLabel,
  runActions,
  runTimeLabel,
  scheduleFromForm,
  scheduleModels,
  scopeCounts,
  statusLabel,
  systemPromptDisplay,
  targetLabel,
  taskHasRecentFailure,
  taskNextLabel,
  tildePath,
  validateForm,
  weekDayLabel,
  type AutomationGroupMode,
  type AutomationScope,
  type AutomationStatusFilter,
  type Destination,
  type FormErrors,
  type RubatoModel,
  type ScheduleLang,
  type SystemPromptDisplay,
  type SystemPromptLibraryStatus,
  type TaskForm,
  type TaskGroup,
} from "./RubatoScheduleSettings.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

/** The current time, refreshed every `intervalMs`, for relative time labels. */
function useRelativeTimeTick(intervalMs = 1_000) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return nowMs;
}

function useScheduleLang(): ScheduleLang {
  return useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage) === "ko" ? "ko" : "en";
}

type EnvironmentId = ReturnType<typeof usePrimaryEnvironmentId>;

/** Tasks change behind the page (the session tool, the CLI, the scheduler): look this often. */
const POLL_MS = 3_000;
/** Next-run labels are relative ("Today at…"); refresh them at least this often. */
const RELABEL_MS = 60_000;

const SCOPES: readonly AutomationScope[] = ["all", "personal", "companion"];
const STATUS_FILTERS: readonly AutomationStatusFilter[] = ["active", "conditional", "inactive", "all"];

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

async function confirm(message: string): Promise<boolean> {
  const answer = requestConfirmDialog(message, { variant: "destructive" });
  return answer ? await answer : window.confirm(message);
}

/** The primary environment's id once its HTTP connection is ready; null until then. */
function useReadyEnvironmentId(): EnvironmentId {
  const environmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(environmentId);
  return Option.isSome(prepared) ? environmentId : null;
}

function useRubatoModels() {
  const providers = useAtomValue(primaryServerProvidersAtom);
  const settings = useAtomValue(primaryServerSettingsAtom);
  return useMemo(() => scheduleModels(providers, settings?.providerInstances), [providers, settings]);
}

function ModelIcon({ slug }: { slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null;
}

type TagTone = "neutral" | "info" | "success" | "warning" | "error";

/** Crisp, understated rectangular tag (never a rounded pill). */
function InlineTag({
  tone = "neutral",
  className,
  children,
}: {
  tone?: TagTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none",
        tone === "neutral" && "border-border/70 bg-muted/40 text-muted-foreground",
        tone === "info" && "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
        tone === "success" && "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        tone === "warning" && "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
        tone === "error" && "border-destructive/30 bg-destructive/10 text-destructive-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

function statusDotClass(tone: "running" | "success" | "failed" | "skipped" | "muted"): string {
  switch (tone) {
    case "running":
      return "bg-sky-500";
    case "success":
      return "bg-emerald-500/80";
    case "failed":
      return "bg-destructive";
    case "skipped":
      return "bg-amber-500/80";
    case "muted":
      return "bg-muted-foreground/45";
  }
}

function runStatusTagTone(run: ScheduleRun, inactive = false): TagTone {
  if (isQuietConditionSkip(run)) return "neutral";
  if (inactive && run.status === "success") return "neutral";
  switch (run.status) {
    case "running":
      return "info";
    case "success":
      return "success";
    case "failed":
      return "error";
    case "skipped":
      return "warning";
  }
}

type View = { readonly mode: "list" } | { readonly mode: "form"; readonly task: ScheduledTask | null };

export function RubatoScheduleSettingsPanel() {
  const lang = useScheduleLang();
  const copy = copyFor(lang);
  const environmentId = useReadyEnvironmentId();
  const [list, setList] = useState<TaskList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<View>({ mode: "list" });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [scope, setScope] = useState<AutomationScope>("all");
  const [statusFilter, setStatusFilter] = useState<AutomationStatusFilter>("active");
  const [search, setSearch] = useState("");
  const [groupMode, setGroupMode] = useState<AutomationGroupMode>("grouped");
  const [inactiveOpen, setInactiveOpen] = useState(false);
  // Bumps whenever the store changes, so an open run history reloads too.
  const [signal, setSignal] = useState(0);
  const revision = useRef<number | null>(null);
  const models = useRubatoModels();
  const promptLibrary = useRubatoSessionPromptLibrary(environmentId);
  const [promptLibraryStates, setPromptLibraryStates] = useState<Readonly<Record<string, SystemPromptLibraryStatus>>>({});
  const promptLibraryStatus: SystemPromptLibraryStatus =
    environmentId === null ? "loading" : (promptLibraryStates[environmentId] ?? "loading");
  const allProjects = useProjects();
  const now = new Date(useRelativeTimeTick(30_000));

  const projectTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of allProjects) {
      if (project.environmentId === environmentId && !map.has(project.workspaceRoot)) {
        map.set(project.workspaceRoot, project.title);
      }
    }
    return map;
  }, [allProjects, environmentId]);

  const load = useCallback(async () => {
    if (environmentId === null) return;
    try {
      const next = await rubatoSchedule.list(environmentId);
      revision.current = next.revision;
      setList(next);
      setLoadError(null);
      setSignal((value) => value + 1);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, [environmentId]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      await load();
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (environmentId === null) return;
    const targetEnv = environmentId;
    let cancelled = false;
    setPromptLibraryStates((current) =>
      current[targetEnv] === "loading" ? current : { ...current, [targetEnv]: "loading" },
    );
    void loadRubatoSessionPrompts(targetEnv).then(
      () => {
        if (!cancelled) {
          setPromptLibraryStates((current) =>
            current[targetEnv] === "ready" ? current : { ...current, [targetEnv]: "ready" },
          );
        }
      },
      () => {
        if (!cancelled) {
          setPromptLibraryStates((current) =>
            current[targetEnv] === "error" ? current : { ...current, [targetEnv]: "error" },
          );
        }
      },
    );
    return () => { cancelled = true; };
  }, [environmentId, view.mode]);

  // A cheap revision read; the list is fetched again only when something changed.
  useEffect(() => {
    if (environmentId === null) return;
    let lastFull = Date.now();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void rubatoSchedule.revision(environmentId).then(
        (next) => {
          if (next.revision !== revision.current || Date.now() - lastFull > RELABEL_MS) {
            lastFull = Date.now();
            void load();
          }
        },
        () => undefined,
      );
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [environmentId, load]);

  const replaceTask = (task: ScheduledTask) =>
    setList((current) =>
      current ? { ...current, tasks: current.tasks.map((entry) => (entry.id === task.id ? task : entry)) } : current,
    );

  const setEnabled = async (task: ScheduledTask, enabled: boolean) => {
    replaceTask({ ...task, enabled });
    try {
      replaceTask(await rubatoSchedule.setEnabled(environmentId, task.id, enabled));
    } catch (error) {
      replaceTask(task);
      reportError(copy.toggleFailed, error);
    }
  };

  const runNow = async (task: ScheduledTask, fromRunId?: string) => {
    try {
      await rubatoSchedule.runNow(environmentId, task.id, fromRunId);
      toastManager.add(
        task.sendTo
          ? { type: "info", title: copy.sent(task.name), description: copy.sentBody(targetLabel(task.sendTo, lang)) }
          : { type: "info", title: copy.started(task.name), description: copy.startedBody },
      );
      setExpanded(task.id);
      void load();
    } catch (error) {
      reportError(copy.runFailed, error);
    }
  };

  const remove = async (task: ScheduledTask) => {
    if (!(await confirm(copy.deleteConfirm(task.name)))) return;
    try {
      await rubatoSchedule.remove(environmentId, task.id);
      toastManager.add({ type: "success", title: copy.deleted(task.name) });
      void load();
    } catch (error) {
      reportError(copy.deleteFailed, error);
    }
  };

  const nameOf = useCallback(
    (slug: string | null) =>
      slug === null ? copy.fields.defaultModel : (models.find((model) => model.slug === slug)?.name ?? slug),
    [copy.fields.defaultModel, models],
  );
  const systemPromptOf = useCallback(
    (task: ScheduledTask) =>
      task.sendTo ? null : systemPromptDisplay(task.systemPrompt, promptLibrary, lang, promptLibraryStatus),
    [promptLibrary, lang, promptLibraryStatus],
  );
  const systemPromptLabelOf = useCallback(
    (task: ScheduledTask) => systemPromptOf(task)?.label ?? null,
    [systemPromptOf],
  );
  const projectTitleOf = useCallback((cwd: string) => projectTitles.get(cwd), [projectTitles]);

  const tasks = list?.tasks ?? null;
  const home = list?.home ?? null;

  const counts = useMemo(() => scopeCounts(tasks ?? []), [tasks]);
  const filtered = useMemo(
    () =>
      filterTasks(tasks ?? [], {
        scope,
        status: statusFilter,
        search,
        modelNameOf: nameOf,
        systemPromptLabelOf,
        home,
        lang,
      }),
    [tasks, scope, statusFilter, search, nameOf, systemPromptLabelOf, home, lang],
  );
  const primaryPartition = useMemo(
    () => partitionAndGroup(filtered.primary, { groupMode, home, projectTitleOf, lang }),
    [filtered.primary, groupMode, home, projectTitleOf, lang],
  );
  const inactivePartition = useMemo(
    () => partitionAndGroup(filtered.inactive, { groupMode, home, projectTitleOf, lang }),
    [filtered.inactive, groupMode, home, projectTitleOf, lang],
  );

  if (view.mode === "form") {
    return (
      <SettingsPageContainer>
        <TaskFormView
          environmentId={environmentId}
          task={view.task}
          models={models}
          promptLibrary={promptLibrary}
          promptLibraryStatus={promptLibraryStatus}
          home={home}
          lang={lang}
          onDone={(saved) => {
            setView({ mode: "list" });
            if (saved) setExpanded(saved.id);
            void load();
          }}
        />
      </SettingsPageContainer>
    );
  }

  const hasTasks = Boolean(tasks && tasks.length > 0);
  const hasFiltersActive = scope !== "all" || statusFilter !== "active" || search.trim() !== "";
  const showSectionHeadings = scope === "all" && primaryPartition.personalCount > 0 && primaryPartition.companionCount > 0;
  const showInactiveSectionHeadings =
    scope === "all" && inactivePartition.personalCount > 0 && inactivePartition.companionCount > 0;

  return (
    <SettingsPageContainer>
      {list && !list.scheduler.running ? (
        <SchedulerOffBanner environmentId={environmentId} lang={lang} onStarted={() => void load()} />
      ) : null}

      <div className="space-y-4">
        {/* Top bar: Layer 1 underline tabs + right actions */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border/70">
          <div role="tablist" aria-label={copy.pageTitle} className="flex items-center gap-5">
            {SCOPES.map((tab) => {
              const active = scope === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setScope(tab)}
                  className={cn(
                    "relative -mb-px inline-flex items-baseline gap-1.5 border-b-2 pb-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "border-foreground font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{copy.tabs[tab]}</span>
                  {tasks !== null ? (
                    <span className="text-xs tabular-nums text-muted-foreground">{counts[tab]}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1.5 pb-2">
            <Button size="xs" variant="ghost" disabled={loading} onClick={() => void refresh()}>
              {loading ? <Spinner className="size-3.5" /> : <RefreshCwIcon className="size-3.5" />}
              {copy.refresh}
            </Button>
            <Button size="xs" variant="outline" onClick={() => setView({ mode: "form", task: null })}>
              <PlusIcon className="size-3.5" />
              {copy.newTask}
            </Button>
          </div>
        </div>

        {/* Layer 2 filter bar: flat segmented control + slim search + group toggle (no pills) */}
        {hasTasks ? (
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <ToggleGroup
              aria-label={copy.sectionTasks}
              variant="segmented"
              value={[statusFilter]}
              onValueChange={(next) => {
                const picked = STATUS_FILTERS.find((entry) => entry === next[0]);
                if (picked) setStatusFilter(picked);
              }}
            >
              {STATUS_FILTERS.map((entry) => (
                <Toggle key={entry} value={entry} className="text-xs">
                  {copy.filters[entry]}
                </Toggle>
              ))}
            </ToggleGroup>

            <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:flex-initial">
              <div className="relative min-w-44 flex-1 sm:w-56 sm:flex-initial">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  nativeInput
                  className="h-8 pr-7 pl-8 text-xs"
                  placeholder={copy.searchPlaceholder}
                  aria-label={copy.searchPlaceholder}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search ? (
                  <button
                    type="button"
                    aria-label={copy.clearSearch}
                    onClick={() => setSearch("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                ) : null}
              </div>
              <Button
                size="xs"
                variant="outline"
                className="h-8 gap-1.5 px-2.5"
                onClick={() => setGroupMode((current) => (current === "grouped" ? "list" : "grouped"))}
              >
                {groupMode === "grouped" ? (
                  <LayersIcon className="size-3.5 text-muted-foreground" />
                ) : (
                  <ListIcon className="size-3.5 text-muted-foreground" />
                )}
                {copy.groupMode[groupMode]}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Loading / error / empty states */}
        {loadError ? (
          <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-foreground">
            <div className="font-medium">{copy.loadFailed}</div>
            <div className="mt-0.5 text-xs opacity-90">{loadError}</div>
          </div>
        ) : null}

        {tasks === null && !loadError ? (
          <div className="flex items-center gap-2 rounded-xl border border-border/60 bg-card/40 px-4 py-5 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <span>{copy.loading}</span>
          </div>
        ) : null}

        {tasks?.length === 0 ? (
          <div className="rounded-xl border border-border/60 bg-card/40">
            <EmptyState lang={lang} onCreate={() => setView({ mode: "form", task: null })} />
          </div>
        ) : null}

        {/* Filtered empty state */}
        {hasTasks && filtered.primary.length === 0 && filtered.inactive.length === 0 ? (
          <div className="flex flex-col items-start gap-2.5 rounded-xl border border-border/60 bg-card/30 px-4 py-5">
            <div className="text-sm font-medium text-foreground">{copy.filteredEmptyTitle}</div>
            <p className="text-xs text-muted-foreground">{copy.filteredEmptyBody}</p>
            {hasFiltersActive ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setScope("all");
                  setStatusFilter("active");
                  setSearch("");
                }}
              >
                {copy.resetFilters}
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* Primary task sections */}
        {hasTasks && filtered.primary.length > 0 ? (
          <TaskSections
            partition={primaryPartition}
            showSectionHeadings={showSectionHeadings}
            groupMode={groupMode}
            environmentId={environmentId}
            home={home}
            now={now}
            lang={lang}
            expanded={expanded}
            signal={signal}
            onToggleExpanded={(id) => setExpanded((current) => (current === id ? null : id))}
            onEnabled={setEnabled}
            onEdit={(task) => setView({ mode: "form", task })}
            onRunNow={runNow}
            onDelete={remove}
            modelNameOf={nameOf}
            systemPromptOf={systemPromptOf}
          />
        ) : null}

        {/* Bottom collapsed disclosure bar for disabled / completed tasks under Active filter */}
        {hasTasks && statusFilter === "active" && filtered.inactive.length > 0 ? (
          <div className="rounded-xl border border-border/60 bg-muted/15">
            <button
              type="button"
              aria-expanded={inactiveOpen}
              onClick={() => setInactiveOpen((current) => !current)}
              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                {inactiveOpen ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
                {copy.inactiveDrawer(filtered.inactive.length)}
              </span>
              <span className="text-[11px]">{inactiveOpen ? copy.drawerHide : copy.drawerShow}</span>
            </button>
            {inactiveOpen ? (
              <div className="border-t border-border/50 p-3">
                <TaskSections
                  partition={inactivePartition}
                  showSectionHeadings={showInactiveSectionHeadings}
                  groupMode={groupMode}
                  environmentId={environmentId}
                  home={home}
                  now={now}
                  lang={lang}
                  expanded={expanded}
                  signal={signal}
                  onToggleExpanded={(id) => setExpanded((current) => (current === id ? null : id))}
                  onEnabled={setEnabled}
                  onEdit={(task) => setView({ mode: "form", task })}
                  onRunNow={runNow}
                  onDelete={remove}
                  modelNameOf={nameOf}
                  systemPromptOf={systemPromptOf}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsPageContainer>
  );
}

function TaskSections({
  partition,
  showSectionHeadings,
  groupMode,
  environmentId,
  home,
  now,
  lang,
  expanded,
  signal,
  onToggleExpanded,
  onEnabled,
  onEdit,
  onRunNow,
  onDelete,
  modelNameOf,
  systemPromptOf,
}: {
  partition: ReturnType<typeof partitionAndGroup>;
  showSectionHeadings: boolean;
  groupMode: AutomationGroupMode;
  environmentId: EnvironmentId;
  home: string | null;
  now: Date;
  lang: ScheduleLang;
  expanded: string | null;
  signal: number;
  onToggleExpanded: (id: string) => void;
  onEnabled: (task: ScheduledTask, enabled: boolean) => void;
  onEdit: (task: ScheduledTask) => void;
  onRunNow: (task: ScheduledTask, fromRunId?: string) => void;
  onDelete: (task: ScheduledTask) => void;
  modelNameOf: (slug: string | null) => string;
  systemPromptOf: (task: ScheduledTask) => SystemPromptDisplay | null;
}) {
  const copy = copyFor(lang);
  const renderGroups = (groups: readonly TaskGroup[]) => (
    <div className="space-y-3">
      {groups.map((group) => (
        <div
          key={group.key}
          className="overflow-hidden rounded-xl border border-border/70 bg-card/40 divide-y divide-border/50"
        >
          {groupMode === "grouped" ? (
            <div className="flex items-center justify-between gap-2 bg-muted/25 px-4 py-2">
              <div className="flex min-w-0 items-center gap-2">
                {group.category === "personal" ? (
                  <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                ) : (
                  <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="truncate text-xs font-medium text-foreground">{group.title}</span>
                {group.subtitle ? (
                  <span
                    className={cn(
                      "hidden truncate text-[11px] text-muted-foreground sm:inline",
                      group.category === "personal" && "font-mono",
                    )}
                    translate={group.category === "personal" ? "no" : undefined}
                  >
                    {group.subtitle}
                  </span>
                ) : null}
              </div>
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                {group.tasks.length}
              </span>
            </div>
          ) : null}
          {group.tasks.map((task) => (
            <TaskRow
              key={task.id}
              environmentId={environmentId}
              task={task}
              home={home}
              now={now}
              lang={lang}
              showProjectInline={groupMode === "list"}
              modelName={modelNameOf(task.model)}
              promptDisplay={systemPromptOf(task)}
              expanded={expanded === task.id}
              signal={signal}
              onToggleExpanded={() => onToggleExpanded(task.id)}
              onEnabled={(enabled) => void onEnabled(task, enabled)}
              onEdit={() => onEdit(task)}
              onRunNow={(fromRunId) => void onRunNow(task, fromRunId)}
              onDelete={() => void onDelete(task)}
              modelNameOf={modelNameOf}
            />
          ))}
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-5">
      {partition.personal.length > 0 ? (
        <section className="space-y-2">
          {showSectionHeadings ? (
            <div className="flex items-baseline justify-between gap-2 px-0.5">
              <div className="flex items-baseline gap-2">
                <h3 className="text-xs font-semibold tracking-tight text-foreground">{copy.sections.personal}</h3>
                <span className="text-xs text-muted-foreground">{copy.sections.personalHint}</span>
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">{partition.personalCount}</span>
            </div>
          ) : null}
          {renderGroups(partition.personal)}
        </section>
      ) : null}

      {partition.companion.length > 0 ? (
        <section className="space-y-2">
          {showSectionHeadings ? (
            <div className="flex items-baseline justify-between gap-2 px-0.5">
              <div className="flex items-baseline gap-2">
                <h3 className="text-xs font-semibold tracking-tight text-foreground">{copy.sections.companion}</h3>
                <span className="text-xs text-muted-foreground">{copy.sections.companionHint}</span>
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">{partition.companionCount}</span>
            </div>
          ) : null}
          {renderGroups(partition.companion)}
        </section>
      ) : null}
    </div>
  );
}

/** The scheduler is off: say what that means and start it from here. */
function SchedulerOffBanner({
  environmentId,
  lang,
  onStarted,
}: {
  environmentId: EnvironmentId;
  lang: ScheduleLang;
  onStarted: () => void;
}) {
  const copy = copyFor(lang);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const start = async () => {
    setStarting(true);
    setFailure(null);
    try {
      await rubatoSchedule.startScheduler(environmentId);
      toastManager.add({ type: "success", title: copy.schedulerStarted });
      onStarted();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
    }
  };
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <TriangleAlertIcon />
      <AlertTitle>{copy.schedulerOff}</AlertTitle>
      <AlertDescription>
        <span>{copy.schedulerOffBody}</span>
        {failure ? (
          <span className="text-destructive-foreground">
            {copy.schedulerStartFailed}: {failure} {copy.schedulerTerminalHint}
          </span>
        ) : null}
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" disabled={starting} onClick={() => void start()}>
          {starting ? <Spinner className="size-3.5" /> : <PlayIcon className="size-3.5" />}
          {starting ? copy.startingScheduler : copy.startScheduler}
        </Button>
      </AlertAction>
    </Alert>
  );
}

function EmptyState({ lang, onCreate }: { lang: ScheduleLang; onCreate: () => void }) {
  const copy = copyFor(lang);
  return (
    <div className="flex flex-col items-start gap-3 px-4 py-5 sm:px-5">
      <div className="flex items-center gap-2 text-sm font-medium">
        <CalendarClockIcon className="size-4 text-muted-foreground" />
        {copy.emptyTitle}
      </div>
      <p className="max-w-prose text-sm text-muted-foreground">{copy.emptyBody}</p>
      <p className="max-w-prose text-xs text-muted-foreground">{copy.emptyHint}</p>
      <Button size="sm" onClick={onCreate}>
        <PlusIcon className="size-3.5" />
        {copy.newTask}
      </Button>
    </div>
  );
}

function ConditionTestPanel({
  result,
  error,
  lang,
}: {
  result: ConditionTestResult | null;
  error: string | null;
  lang: ScheduleLang;
}) {
  const copy = copyFor(lang);
  if (error) {
    return (
      <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
        {error}
      </div>
    );
  }
  if (!result) return null;
  const tone: TagTone = result.error ? "error" : result.matched ? "success" : "neutral";
  const badgeText = result.error
    ? copy.conditionError
    : result.matched
      ? copy.conditionMatched
      : copy.conditionUnmet;
  const preview = result.error || result.output || result.stderr;
  return (
    <div className="space-y-1.5 rounded-lg border border-border/60 bg-background/50 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <InlineTag tone={tone}>{badgeText}</InlineTag>
        {result.matched && !result.error ? (
          <span className="text-muted-foreground">
            {result.wouldTrigger ? copy.conditionWouldRun : `${copy.conditionUnchanged} · ${copy.conditionWouldSkip}`}
          </span>
        ) : null}
        {result.exitCode !== null ? (
          <span className="text-muted-foreground" translate="no">
            exit {result.exitCode}
          </span>
        ) : null}
        <span className="text-muted-foreground" translate="no">
          {result.durationMs}ms
        </span>
      </div>
      {preview ? (
        <pre
          translate="no"
          className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded border border-border/40 bg-background/60 p-2 font-mono text-[11px] text-foreground/90"
        >
          {preview}
          {result.truncated ? "\n…(truncated)" : ""}
        </pre>
      ) : null}
    </div>
  );
}

function TaskRow({
  environmentId,
  task,
  home,
  now,
  lang,
  showProjectInline,
  modelName,
  promptDisplay,
  expanded,
  signal,
  onToggleExpanded,
  onEnabled,
  onEdit,
  onRunNow,
  onDelete,
  modelNameOf,
}: {
  environmentId: EnvironmentId;
  task: ScheduledTask;
  home: string | null;
  now: Date;
  lang: ScheduleLang;
  showProjectInline: boolean;
  modelName: string;
  promptDisplay: SystemPromptDisplay | null;
  expanded: boolean;
  signal: number;
  onToggleExpanded: () => void;
  onEnabled: (enabled: boolean) => void;
  onEdit: () => void;
  onRunNow: (fromRunId?: string) => void;
  onDelete: () => void;
  modelNameOf: (slug: string | null) => string;
}) {
  const copy = copyFor(lang);
  const [showCommand, setShowCommand] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConditionTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const stop = {
    onClick: (event: MouseEvent) => event.stopPropagation(),
    onKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
  };

  const inactive = !task.enabled;
  const nextLabel = taskNextLabel(task, now, lang);
  const scheduleSentence = formatScheduleSummary(task.schedule, now, lang);
  const lastRunSummary = lastRunCompactLabel(task.lastRun, now, lang, inactive);
  const condStatus = task.condition ? conditionStatusText(task.conditionState, now, lang) : null;
  const recentFailure = task.enabled && taskHasRecentFailure(task);

  const runConditionCheck = async () => {
    if (!task.condition || environmentId === null) return;
    setTesting(true);
    setTestError(null);
    if (!expanded) onToggleExpanded();
    try {
      const res = await rubatoSchedule.testCondition(environmentId, { taskId: task.id });
      setTestResult(res);
    } catch (cause) {
      setTestResult(null);
      setTestError(cause instanceof Error ? cause.message : copy.conditionTestFailed);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      className={cn(
        "px-4 py-3 transition-colors",
        inactive ? "opacity-65 hover:bg-accent/20 hover:opacity-90" : "hover:bg-accent/25",
      )}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggleExpanded}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggleExpanded();
          }
        }}
        className="cursor-pointer focus-visible:outline-none"
      >
        {/* Line 1: chevron + name + subtle rectangular tags | right: next run/off/done + switch + menu */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {expanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span
              className={cn(
                "truncate text-sm font-medium",
                inactive ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {task.name}
            </span>
            {task.condition ? <InlineTag tone="info">{copy.tags.conditional}</InlineTag> : null}
            {recentFailure ? <InlineTag tone="error">{copy.tags.recentFailure}</InlineTag> : null}
          </div>

          <div className="flex shrink-0 items-center gap-2.5" {...stop}>
            <span
              className={cn(
                "hidden text-xs tabular-nums sm:inline",
                nextLabel.tone === "active" ? "text-muted-foreground" : "text-muted-foreground/75",
              )}
            >
              {nextLabel.text}
            </span>
            <Switch
              aria-label={copy.enabledLabel(task.name)}
              checked={task.enabled}
              onCheckedChange={(enabled) => onEnabled(enabled)}
            />
            <Menu>
              <MenuTrigger
                render={<Button size="icon-xs" variant="ghost-muted" aria-label={copy.taskOptions(task.name)} />}
              >
                <MoreVerticalIcon />
              </MenuTrigger>
              <MenuPopup align="end" className="min-w-44">
                <MenuItem onClick={onEdit}>
                  <PencilIcon />
                  {copy.menu.edit}
                </MenuItem>
                <MenuItem disabled={task.running} onClick={() => onRunNow()}>
                  <PlayIcon />
                  {copy.menu.runNow}
                </MenuItem>
                {task.condition ? (
                  <MenuItem disabled={testing || environmentId === null} onClick={() => void runConditionCheck()}>
                    <FlaskConicalIcon />
                    {copy.checkCondition}
                  </MenuItem>
                ) : null}
                <MenuItem variant="destructive" onClick={onDelete}>
                  <Trash2Icon />
                  {copy.menu.delete}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        </div>

        {/* Line 2: concise schedule sentence · model/target · inline status dot + last run */}
        <div className="mt-1 ml-5.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{scheduleSentence}</span>
          <span aria-hidden>·</span>
          {task.sendTo ? (
            <span className="inline-flex items-center gap-1">
              <MessageSquareIcon className="size-3 shrink-0" aria-hidden />
              <span>{targetLabel(task.sendTo, lang)}</span>
            </span>
          ) : (
            <>
              <span className="inline-flex items-center gap-1">
                {task.model ? <ModelIcon slug={task.model} /> : null}
                <span>{modelName}</span>
              </span>
              {promptDisplay ? (
                <>
                  <span aria-hidden>·</span>
                  <span
                    className={cn(
                      "inline-flex max-w-44 items-center gap-1",
                      promptDisplay.status !== "ok" && "text-destructive-foreground",
                    )}
                    title={promptDisplay.source ? tildePath(promptDisplay.source, home) : promptDisplay.label}
                  >
                    <SparklesIcon className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{promptDisplay.label}</span>
                    {promptDisplay.status === "missing" ? (
                      <span className="shrink-0">({copy.fields.systemPromptMissingBadge})</span>
                    ) : promptDisplay.status === "unregistered" ? (
                      <span className="shrink-0">({copy.fields.systemPromptUnregisteredBadge})</span>
                    ) : null}
                  </span>
                </>
              ) : null}
              {showProjectInline && task.cwd ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="truncate font-mono text-[11px]" translate="no">
                    {tildePath(task.cwd, home)}
                  </span>
                </>
              ) : null}
            </>
          )}
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1.5">
            {lastRunSummary.tone === "running" ? (
              <Spinner className="size-3" />
            ) : (
              <span
                className={cn("size-1.5 shrink-0 rounded-full", statusDotClass(lastRunSummary.tone))}
                aria-hidden
              />
            )}
            <span className={cn(lastRunSummary.tone === "failed" && "text-destructive-foreground")}>
              {lastRunSummary.text}
            </span>
          </span>
        </div>

        {/* Line 3 (conditional tasks only): human-readable condition summary + quiet check state */}
        {task.condition ? (
          <div className="mt-1 ml-5.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground/90">
            <span className="inline-flex min-w-0 items-center gap-1 text-foreground/80">
              <FilterIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{task.condition.summary ?? copy.conditionFallbackSummary}</span>
            </span>
            {condStatus ? (
              <>
                <span aria-hidden>·</span>
                <span
                  className={cn(
                    condStatus.tone === "error" && "text-destructive-foreground",
                    condStatus.tone === "muted" && "text-muted-foreground",
                  )}
                >
                  {condStatus.label}
                </span>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Expanded management drawer */}
      {expanded ? (
        <div className="mt-3 ml-5.5 space-y-3 border-t border-border/50 pt-3" {...stop}>
          {/* Quick action bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="outline" disabled={task.running} onClick={() => onRunNow()}>
              <PlayIcon className="size-3" />
              {copy.runNow}
            </Button>
            {task.condition ? (
              <Button
                size="xs"
                variant="outline"
                disabled={testing || environmentId === null}
                onClick={() => void runConditionCheck()}
              >
                {testing ? <Spinner className="size-3" /> : <FlaskConicalIcon className="size-3" />}
                {testing ? copy.fields.conditionTesting : copy.checkCondition}
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={onEdit}>
              <PencilIcon className="size-3" />
              {copy.editModelAndSettings}
            </Button>
          </div>

          {promptDisplay && promptDisplay.status !== "ok" ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{copy.fields.systemPromptMissingWarning}</span>
            </div>
          ) : null}

          {/* Conditional info box */}
          {task.condition ? (
            <div className="space-y-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <FilterIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="font-medium text-foreground">
                    {task.condition.summary ?? copy.conditionFallbackSummary}
                  </span>
                  <InlineTag tone="neutral">{copy.fields.conditionModes[task.condition.mode]}</InlineTag>
                  <span className="text-muted-foreground" translate="no">
                    {task.condition.timeoutSec}s
                  </span>
                </div>
                <Button size="xs" variant="ghost" onClick={() => setShowCommand((current) => !current)}>
                  <TerminalIcon className="size-3" />
                  {showCommand ? copy.conditionHideCommand : copy.conditionShowCommand}
                </Button>
              </div>
              {task.conditionState?.lastError ? (
                <p className="text-destructive-foreground">{task.conditionState.lastError}</p>
              ) : null}
              {showCommand ? (
                <pre
                  translate="no"
                  className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded border border-border/40 bg-background/70 p-2 font-mono text-[11px] text-muted-foreground"
                >
                  {task.condition.command}
                </pre>
              ) : null}
              <ConditionTestPanel result={testResult} error={testError} lang={lang} />
            </div>
          ) : null}

          <RunHistory
            environmentId={environmentId}
            task={task}
            lang={lang}
            signal={signal}
            modelNameOf={modelNameOf}
            onRerun={(run) => onRunNow(run.id)}
          />
        </div>
      ) : null}
    </div>
  );
}

function RunHistory({
  environmentId,
  task,
  lang,
  signal,
  modelNameOf,
  onRerun,
}: {
  environmentId: EnvironmentId;
  task: ScheduledTask;
  lang: ScheduleLang;
  signal: number;
  modelNameOf: (slug: string | null) => string;
  onRerun: (run: ScheduleRun) => void;
}) {
  const copy = copyFor(lang);
  const [runs, setRuns] = useState<ScheduleRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nowMs = useRelativeTimeTick(1_000);
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    rubatoSchedule.runs(environmentId, task.id).then(
      (next) => {
        if (cancelled) return;
        setRuns(next.runs);
        setError(null);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, task.id, signal]);

  const openThread = async (run: ScheduleRun) => {
    if (!run.sessionId || environmentId === null) return;
    try {
      const { threadId } = await rubatoSchedule.thread(environmentId, run.sessionId, run.serverId);
      if (!threadId) {
        toastManager.add({ type: "info", title: copy.threadPending });
        return;
      }
      await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    } catch (cause) {
      reportError(copy.threadFailed, cause);
    }
  };

  const now = new Date(nowMs);
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted-foreground">{copy.history}</div>
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
      {runs === null && !error ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3" /> {copy.historyLoading}
        </p>
      ) : null}
      {runs?.length === 0 ? <p className="text-xs text-muted-foreground">{copy.historyEmpty}</p> : null}
      {runs && runs.length > 0 ? (
        <ol className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/40">
          {runs.map((run) => {
            const actions = runActions(run);
            const reason = reasonLabel(run, lang);
            const duration = durationLabel(run, nowMs, lang);
            const quietSkip = isQuietConditionSkip(run);
            return (
              <li
                key={run.id}
                className={cn(
                  "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs",
                  quietSkip && "text-muted-foreground/80",
                )}
              >
                <InlineTag tone={runStatusTagTone(run, !task.enabled)}>
                  {run.status === "running" ? <Spinner className="size-3" /> : null}
                  {statusLabel(run, lang)}
                </InlineTag>
                <span className="min-w-0 flex-1">
                  <span className={cn(quietSkip ? "text-muted-foreground" : "text-foreground/90")}>
                    {run.trigger === "manual" ? `${copy.manual} · ` : ""}
                    {runTimeLabel(run, now, lang)}
                  </span>
                  {duration ? <span className="text-muted-foreground"> · {duration}</span> : null}
                  {run.status !== "skipped" && !task.sendTo && (run.model || task.model) ? (
                    <span className="text-muted-foreground"> · {modelNameOf(run.model ?? task.model)}</span>
                  ) : null}
                  {reason ? (
                    <span
                      className={cn(
                        "line-clamp-3 block whitespace-pre-line",
                        run.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
                      )}
                    >
                      {reason}
                      {run.detail ? `: ${run.detail}` : ""}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {actions.openThread ? (
                    <Button size="xs" variant="ghost" onClick={() => void openThread(run)}>
                      <MessageSquareIcon className="size-3" />
                      {run.kind === "message" ? copy.openConversation : copy.openThread}
                    </Button>
                  ) : null}
                  {actions.rerun ? (
                    <Button size="xs" variant="outline" disabled={task.running} onClick={() => onRerun(run)}>
                      {actions.rerun === "retry" ? (
                        <RotateCcwIcon className="size-3" />
                      ) : (
                        <PlayIcon className="size-3" />
                      )}
                      {actions.rerun === "retry" ? copy.retry : copy.runNow}
                    </Button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

// ── The form ────────────────────────────────────────────────────────────────

const OTHER_FOLDER = "__other__";
const DEFAULT = "__default__";
const CUSTOM_SYSTEM_PROMPT = "__custom__";
const KINDS: readonly ScheduleKind[] = ["daily", "weekdays", "weekly", "interval", "once"];
const DESTINATIONS: readonly Destination[] = ["session", "companion", "conversation"];

function FieldError({ message }: { message: string | undefined }) {
  return message ? <p className="mt-1.5 text-xs text-destructive-foreground">{message}</p> : null;
}

function TaskFormView({
  environmentId,
  task,
  models,
  promptLibrary,
  promptLibraryStatus,
  home,
  lang,
  onDone,
}: {
  environmentId: EnvironmentId;
  task: ScheduledTask | null;
  models: readonly RubatoModel[];
  promptLibrary: readonly SessionPromptEntry[];
  promptLibraryStatus: SystemPromptLibraryStatus;
  home: string | null;
  lang: ScheduleLang;
  onDone: (saved: ScheduledTask | null) => void;
}) {
  const copy = copyFor(lang);
  const id = useId();
  const [form, setForm] = useState<TaskForm>(() =>
    task ? formFromTask(task, new Date()) : emptyForm(new Date()),
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<SchedulePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [testingCondition, setTestingCondition] = useState(false);
  const [conditionTestResult, setConditionTestResult] = useState<ConditionTestResult | null>(null);
  const [conditionTestError, setConditionTestError] = useState<string | null>(null);
  const set = (patch: Partial<TaskForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch)) delete next[key as keyof FormErrors];
      if ("kind" in patch || "everyHours" in patch || "everyMinutes" in patch || "windowOn" in patch) delete next.schedule;
      if ("windowStart" in patch || "windowEnd" in patch) delete next.window;
      if ("systemPromptMode" in patch || "systemPromptId" in patch) {
        delete next.systemPrompt;
        delete next.systemPromptText;
        delete next.systemPromptLabel;
      }
      return next;
    });
    if ("conditionCommand" in patch || "conditionMode" in patch || "conditionTimeoutSec" in patch || "conditionOn" in patch) {
      setConditionTestResult(null);
      setConditionTestError(null);
    }
  };

  // Projects the app already shows, one per folder.
  const allProjects = useProjects();
  const projects = useMemo(() => {
    const seen = new Set<string>();
    return allProjects.filter((project) => {
      if (project.environmentId !== environmentId || seen.has(project.workspaceRoot)) return false;
      seen.add(project.workspaceRoot);
      return true;
    });
  }, [allProjects, environmentId]);
  const [otherFolder, setOtherFolder] = useState(
    () => form.cwd !== "" && !projects.some((project) => project.workspaceRoot === form.cwd),
  );

  // The schedule preview validates via the store and renders localized summary + next run.
  const schedule = scheduleFromForm(form);
  const scheduleKey = JSON.stringify(schedule);
  useEffect(() => {
    if (!schedule || environmentId === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      rubatoSchedule.preview(environmentId, schedule).then(
        (next) => {
          if (cancelled) return;
          setPreview(next);
          setPreviewError(null);
        },
        (cause: unknown) => {
          if (cancelled) return;
          setPreview(null);
          setPreviewError(cause instanceof Error ? cause.message : String(cause));
        },
      );
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // scheduleKey stands for schedule's contents.
  }, [scheduleKey, environmentId]);

  const model = models.find((entry) => entry.slug === form.model) ?? null;
  const message = form.destination !== "session";
  const destinations: readonly Destination[] =
    task && destinationOf(task.sendTo) === "conversation" ? DESTINATIONS : ["session", "companion"];
  const availablePrompts = useMemo(
    () => promptLibrary.filter((entry) => !entry.missing),
    [promptLibrary],
  );
  const selectedPromptDisplay = useMemo(
    () =>
      form.systemPromptMode === "registered" && form.systemPromptId
        ? systemPromptDisplay({ id: form.systemPromptId }, promptLibrary, lang, promptLibraryStatus)
        : null,
    [form.systemPromptMode, form.systemPromptId, promptLibrary, lang, promptLibraryStatus],
  );
  const missingSelectedPrompt = Boolean(selectedPromptDisplay && selectedPromptDisplay.status !== "ok");
  const systemPromptSelectValue =
    form.systemPromptMode === "default"
      ? DEFAULT
      : form.systemPromptMode === "inline"
        ? CUSTOM_SYSTEM_PROMPT
        : form.systemPromptId || DEFAULT;
  const systemPromptTriggerLabel =
    form.systemPromptMode === "default"
      ? copy.fields.systemPromptDefault
      : form.systemPromptMode === "inline"
        ? copy.fields.systemPromptCustom
        : (selectedPromptDisplay?.label ?? copy.fields.systemPromptDefault);

  const pickFolder = async () => {
    const picked = await readLocalApi()?.dialogs.pickFolder(form.cwd ? { initialPath: form.cwd } : undefined);
    if (picked) {
      set({ cwd: picked });
      setOtherFolder(!projects.some((project) => project.workspaceRoot === picked));
    }
  };

  const save = async () => {
    const found = validateForm(form, lang);
    const input = inputFromForm(form);
    if (!input) {
      setErrors(found);
      return;
    }
    setSaving(true);
    try {
      const saved = task
        ? await rubatoSchedule.update(environmentId, task.id, input)
        : await rubatoSchedule.create(environmentId, input);
      onDone(saved);
    } catch (cause) {
      const field = isRubatoRequestError(cause) ? formFieldOf(cause.field) : null;
      if (field) setErrors({ [field]: cause instanceof Error ? cause.message : String(cause) });
      else reportError(copy.saveFailed, cause);
    } finally {
      setSaving(false);
    }
  };

  const testCondition = async () => {
    const found = validateForm(form, lang);
    const cond = conditionInputFromForm(form);
    if (!cond) {
      setErrors((current) => ({
        ...current,
        ...(found.conditionCommand ? { conditionCommand: found.conditionCommand } : {}),
        ...(found.conditionSummary ? { conditionSummary: found.conditionSummary } : {}),
        ...(found.conditionTimeout ? { conditionTimeout: found.conditionTimeout } : {}),
      }));
      return;
    }
    setTestingCondition(true);
    setConditionTestError(null);
    try {
      const res = await rubatoSchedule.testCondition(environmentId, {
        condition: cond,
        cwd: form.destination === "session" && form.cwd.trim() ? form.cwd.trim() : null,
        ...(task ? { taskId: task.id } : {}),
      });
      setConditionTestResult(res);
    } catch (cause) {
      setConditionTestResult(null);
      setConditionTestError(cause instanceof Error ? cause.message : copy.conditionTestFailed);
    } finally {
      setTestingCondition(false);
    }
  };

  const timeInput = (label: string, value: string, onChange: (value: string) => void, invalid?: boolean) => (
    <Input
      nativeInput
      type="time"
      aria-label={label}
      aria-invalid={invalid || undefined}
      className="h-8 w-32"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );

  let scheduleInputs: ReactNode = null;
  switch (form.kind) {
    case "daily":
    case "weekdays":
      scheduleInputs = (
        <Labeled label={copy.fields.time}>
          {timeInput(copy.fields.time, form.time, (time) => set({ time }), Boolean(errors.time))}
        </Labeled>
      );
      break;
    case "weekly":
      scheduleInputs = (
        <>
          <Labeled label={copy.fields.days}>
            <ToggleGroup
              aria-label={copy.fields.days}
              variant="segmented"
              multiple
              value={[...form.days]}
              onValueChange={(next) =>
                set({ days: WEEK.map((entry) => entry.day).filter((day) => (next as string[]).includes(day)) })
              }
            >
              {WEEK.map((entry) => (
                <Toggle key={entry.day} value={entry.day} className="min-w-10">
                  {weekDayLabel(entry.day, lang)}
                </Toggle>
              ))}
            </ToggleGroup>
          </Labeled>
          <Labeled label={copy.fields.time}>
            {timeInput(copy.fields.time, form.time, (time) => set({ time }), Boolean(errors.time))}
          </Labeled>
        </>
      );
      break;
    case "interval": {
      const selectedPresetValue = intervalPresetValue(form);
      const selectedPreset = INTERVAL_PRESETS.find((entry) => entry.value === selectedPresetValue);
      const selectedPresetLabel = selectedPreset
        ? intervalPresetLabel(selectedPreset, lang)
        : copy.fields.hours(form.everyHours);
      scheduleInputs = (
        <>
          <Labeled label={copy.fields.every}>
            <Select
              value={selectedPresetValue}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                const parsed = intervalFromPreset(next);
                if (parsed) set(parsed);
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={copy.fields.every}>
                <SelectValue>{selectedPresetLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {INTERVAL_PRESETS.map((preset) => (
                  <SelectItem key={preset.value} value={preset.value}>
                    {intervalPresetLabel(preset, lang)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Labeled>
          <Labeled label={copy.fields.window}>
            <span className="flex flex-wrap items-center gap-2">
              <Switch
                aria-label={copy.fields.window}
                checked={form.windowOn}
                onCheckedChange={(windowOn) => set({ windowOn })}
              />
              {form.windowOn ? (
                <>
                  {timeInput(`${copy.fields.window} start`, form.windowStart, (windowStart) => set({ windowStart }), Boolean(errors.window))}
                  <span className="text-xs text-muted-foreground">{copy.fields.windowTo}</span>
                  {timeInput(`${copy.fields.window} end`, form.windowEnd, (windowEnd) => set({ windowEnd }), Boolean(errors.window))}
                </>
              ) : null}
            </span>
          </Labeled>
        </>
      );
      break;
    }
    case "once":
      scheduleInputs = (
        <>
          <Labeled label={copy.fields.date}>
            <Input
              nativeInput
              type="date"
              aria-label={copy.fields.date}
              aria-invalid={Boolean(errors.date) || undefined}
              className="h-8 w-40"
              value={form.date}
              onChange={(event) => set({ date: event.target.value })}
            />
          </Labeled>
          <Labeled label={copy.fields.time}>
            {timeInput(copy.fields.time, form.time, (time) => set({ time }), Boolean(errors.time))}
          </Labeled>
        </>
      );
      break;
  }

  const scheduleError = errors.schedule ?? errors.days ?? errors.time ?? errors.date ?? errors.window;
  const previewNow = new Date();
  const localizedPreviewSummary = schedule ? formatScheduleSummary(schedule, previewNow, lang) : preview?.summary ?? null;
  const localizedPreviewNext = preview?.nextRunAt ? formatNextRunLocalized(preview.nextRunAt, previewNow, lang) : null;

  return (
    <>
      <div>
        <Button size="xs" variant="ghost" onClick={() => onDone(null)}>
          <ChevronLeftIcon className="size-3.5" />
          {copy.back}
        </Button>
      </div>
      <SettingsSection id="scheduled-task-form" title={task ? copy.editTitle : copy.createTitle}>
        <SettingsRow title={<label htmlFor={`${id}-name`}>{copy.fields.name}</label>}>
          <Input
            id={`${id}-name`}
            className="mt-2"
            placeholder={copy.fields.namePlaceholder}
            maxLength={80}
            value={form.name}
            aria-invalid={Boolean(errors.name) || undefined}
            onChange={(event) => set({ name: event.target.value })}
          />
          <FieldError message={errors.name} />
        </SettingsRow>

        <SettingsRow title={copy.fields.action} description={copy.fields.actionHint[form.destination]}>
          <div className="mt-2 space-y-2">
            <ToggleGroup
              aria-label={copy.fields.action}
              variant="segmented"
              value={[form.destination]}
              onValueChange={(next) => {
                const destination = destinations.find((entry) => entry === next[0]);
                if (destination) set({ destination });
              }}
            >
              {destinations.map((destination) => (
                <Toggle key={destination} value={destination}>
                  {copy.destinations[destination]}
                </Toggle>
              ))}
            </ToggleGroup>
            {form.destination === "conversation" ? (
              <Input
                className="min-w-56 font-mono text-xs"
                placeholder={copy.fields.conversationPlaceholder}
                aria-label={copy.fields.conversation}
                aria-invalid={Boolean(errors.conversation) || undefined}
                value={form.conversation}
                onChange={(event) => set({ conversation: event.target.value })}
              />
            ) : null}
          </div>
          <FieldError message={errors.conversation} />
        </SettingsRow>

        {form.destination === "session" ? (
          <SettingsRow title={copy.fields.project} description={copy.fields.projectHint}>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {projects.length > 0 ? (
                <Select
                  value={otherFolder ? OTHER_FOLDER : form.cwd || null}
                  onValueChange={(next) => {
                    if (typeof next !== "string") return;
                    if (next === OTHER_FOLDER) {
                      setOtherFolder(true);
                      return;
                    }
                    setOtherFolder(false);
                    set({ cwd: next });
                  }}
                >
                  <SelectTrigger size="sm" className="min-w-56" aria-label={copy.fields.project}>
                    <SelectValue>
                      {otherFolder
                        ? copy.fields.otherFolder
                        : (projects.find((project) => project.workspaceRoot === form.cwd)?.title ??
                          (form.cwd ? tildePath(form.cwd, home) : (
                            <span className="text-muted-foreground">{copy.fields.chooseProject}</span>
                          )))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {projects.map((project) => (
                      <SelectItem key={project.workspaceRoot} value={project.workspaceRoot}>
                        <span className="flex flex-col">
                          <span>{project.title}</span>
                          <span className="text-xs text-muted-foreground" translate="no">
                            {tildePath(project.workspaceRoot, home)}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                    <SelectItem value={OTHER_FOLDER}>{copy.fields.otherFolder}</SelectItem>
                  </SelectPopup>
                </Select>
              ) : null}
              {otherFolder || projects.length === 0 ? (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <Input
                    className="min-w-56 flex-1 font-mono text-xs"
                    placeholder={copy.fields.folderPlaceholder}
                    aria-label={copy.fields.project}
                    aria-invalid={Boolean(errors.cwd) || undefined}
                    value={form.cwd}
                    onChange={(event) => set({ cwd: event.target.value })}
                  />
                  {window.desktopBridge ? (
                    <Button size="sm" variant="outline" onClick={() => void pickFolder()}>
                      <FolderOpenIcon className="size-3.5" />
                      {copy.fields.browse}
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </div>
            <FieldError message={errors.cwd} />
          </SettingsRow>
        ) : null}

        <SettingsRow
          title={<label htmlFor={`${id}-prompt`}>{message ? copy.fields.message : copy.fields.prompt}</label>}
          description={message ? copy.fields.messageHint : copy.fields.promptHint}
        >
          <Textarea
            id={`${id}-prompt`}
            className="mt-2 min-h-24"
            placeholder={message ? copy.fields.messagePlaceholder : copy.fields.promptPlaceholder}
            value={form.prompt}
            aria-invalid={Boolean(errors.prompt) || undefined}
            onChange={(event) => set({ prompt: event.target.value })}
          />
          <FieldError message={errors.prompt} />
        </SettingsRow>

        {message ? null : (
          <SettingsRow title={copy.fields.model} description={copy.fields.modelHint}>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Select
                value={form.model ?? DEFAULT}
                onValueChange={(next) => {
                  if (typeof next !== "string") return;
                  const slug = next === DEFAULT ? null : next;
                  const levels = models.find((entry) => entry.slug === slug)?.reasoning ?? [];
                  set({ model: slug, thinking: levels.some((level) => level.id === form.thinking) ? form.thinking : null });
                }}
              >
                <SelectTrigger size="sm" className="min-w-56" aria-label={copy.fields.model}>
                  <SelectValue>
                    <span className="inline-flex items-center gap-2">
                      {form.model ? <ModelIcon slug={form.model} /> : null}
                      {form.model ? (model?.name ?? form.model) : copy.fields.defaultModel}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem value={DEFAULT}>{copy.fields.defaultModel}</SelectItem>
                  {models.map((entry) => (
                    <SelectItem key={entry.slug} value={entry.slug}>
                      <span className="inline-flex items-center gap-2">
                        <ModelIcon slug={entry.slug} />
                        {entry.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {model && model.reasoning.length > 0 ? (
                <Select
                  value={form.thinking ?? DEFAULT}
                  onValueChange={(next) => {
                    if (typeof next === "string") set({ thinking: next === DEFAULT ? null : next });
                  }}
                >
                  <SelectTrigger size="sm" className="w-56" aria-label={copy.fields.thinking}>
                    <SelectValue>
                      {copy.fields.thinking}:{" "}
                      {model.reasoning.find((level) => level.id === form.thinking)?.label ?? copy.fields.defaultThinking}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem value={DEFAULT}>{copy.fields.defaultThinking}</SelectItem>
                    {model.reasoning.map((level) => (
                      <SelectItem key={level.id} value={level.id}>
                        {level.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
            </div>
            <FieldError message={errors.model ?? errors.thinking} />
          </SettingsRow>
        )}

        {message ? null : (
          <SettingsRow title={copy.fields.systemPrompt} description={copy.fields.systemPromptHint}>
            <div className="mt-2 space-y-2.5">
              <Select
                value={systemPromptSelectValue}
                onValueChange={(next) => {
                  if (typeof next !== "string") return;
                  if (next === DEFAULT) {
                    set({ systemPromptMode: "default" });
                    return;
                  }
                  if (next === CUSTOM_SYSTEM_PROMPT) {
                    set({ systemPromptMode: "inline" });
                    return;
                  }
                  set({ systemPromptMode: "registered", systemPromptId: next });
                }}
              >
                <SelectTrigger size="sm" className="min-w-56" aria-label={copy.fields.systemPrompt}>
                  <SelectValue>
                    <span className="inline-flex min-w-0 items-center gap-2">
                      {form.systemPromptMode !== "default" ? (
                        <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      ) : null}
                      <span className="truncate">{systemPromptTriggerLabel}</span>
                      {selectedPromptDisplay?.status === "missing" ? (
                        <span className="shrink-0 text-xs text-destructive-foreground">
                          ({copy.fields.systemPromptMissingBadge})
                        </span>
                      ) : selectedPromptDisplay?.status === "unregistered" ? (
                        <span className="shrink-0 text-xs text-destructive-foreground">
                          ({copy.fields.systemPromptUnregisteredBadge})
                        </span>
                      ) : null}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem value={DEFAULT}>{copy.fields.systemPromptDefault}</SelectItem>
                  {availablePrompts.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{entry.label}</span>
                        <span className="truncate font-mono text-xs text-muted-foreground" translate="no">
                          {tildePath(entry.source, home)}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                  {form.systemPromptMode === "registered" &&
                  form.systemPromptId &&
                  !availablePrompts.some((entry) => entry.id === form.systemPromptId) ? (
                    <SelectItem value={form.systemPromptId}>
                      <span className="flex min-w-0 flex-col">
                        <span className={cn("truncate", selectedPromptDisplay?.status !== "ok" && "text-destructive-foreground")}>
                          {selectedPromptDisplay?.label ?? form.systemPromptId}
                          {selectedPromptDisplay?.status === "missing"
                            ? ` (${copy.fields.systemPromptMissingBadge})`
                            : selectedPromptDisplay?.status === "unregistered"
                              ? ` (${copy.fields.systemPromptUnregisteredBadge})`
                              : ""}
                        </span>
                        {selectedPromptDisplay?.source ? (
                          <span className="truncate font-mono text-xs text-muted-foreground" translate="no">
                            {tildePath(selectedPromptDisplay.source, home)}
                          </span>
                        ) : null}
                      </span>
                    </SelectItem>
                  ) : null}
                  <SelectItem value={CUSTOM_SYSTEM_PROMPT}>{copy.fields.systemPromptCustom}</SelectItem>
                </SelectPopup>
              </Select>
              <FieldError message={errors.systemPrompt} />

              {promptLibraryStatus === "error" ? (
                <p className="text-xs text-muted-foreground">{copy.fields.systemPromptLoadError}</p>
              ) : null}

              {missingSelectedPrompt ? (
                <Alert variant="warning">
                  <TriangleAlertIcon />
                  <AlertDescription>{copy.fields.systemPromptMissingWarning}</AlertDescription>
                </Alert>
              ) : null}

              {form.systemPromptMode === "inline" ? (
                <div className="space-y-3 rounded-lg border border-border/60 bg-background/30 p-3">
                  <div>
                    <label htmlFor={`${id}-sp-label`} className="block text-xs font-medium text-muted-foreground">
                      {copy.fields.systemPromptLabel}
                    </label>
                    <Input
                      id={`${id}-sp-label`}
                      className="mt-1.5"
                      placeholder={copy.fields.systemPromptLabelPlaceholder}
                      maxLength={200}
                      value={form.systemPromptLabel}
                      aria-invalid={Boolean(errors.systemPromptLabel) || undefined}
                      onChange={(event) => set({ systemPromptLabel: event.target.value })}
                    />
                    <FieldError message={errors.systemPromptLabel} />
                  </div>
                  <div>
                    <label htmlFor={`${id}-sp-text`} className="block text-xs font-medium text-muted-foreground">
                      {copy.fields.systemPromptText}
                    </label>
                    <Textarea
                      id={`${id}-sp-text`}
                      className="mt-1.5 min-h-28"
                      placeholder={copy.fields.systemPromptTextPlaceholder}
                      value={form.systemPromptText}
                      aria-invalid={Boolean(errors.systemPromptText) || undefined}
                      onChange={(event) => set({ systemPromptText: event.target.value })}
                    />
                    <FieldError message={errors.systemPromptText} />
                  </div>
                </div>
              ) : null}
            </div>
          </SettingsRow>
        )}

        <SettingsRow title={copy.fields.schedule}>
          <div className="mt-2 space-y-3">
            <ToggleGroup
              aria-label={copy.fields.schedule}
              variant="segmented"
              value={[form.kind]}
              onValueChange={(next) => {
                const kind = KINDS.find((entry) => entry === next[0]);
                if (kind) set({ kind });
              }}
            >
              {KINDS.map((kind) => (
                <Toggle key={kind} value={kind}>
                  {copy.kinds[kind]}
                </Toggle>
              ))}
            </ToggleGroup>
            <div className="space-y-2.5">{scheduleInputs}</div>
            <FieldError message={scheduleError} />
            <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm">
              {preview && localizedPreviewSummary ? (
                <>
                  <div>{localizedPreviewSummary}</div>
                  <div className="text-xs text-muted-foreground">
                    {copy.nextRun}: {localizedPreviewNext ?? copy.noNextRun}
                  </div>
                </>
              ) : previewError ? (
                <div className="text-xs text-destructive-foreground">{previewError}</div>
              ) : (
                <div className="text-xs text-muted-foreground">
                  {copy.nextRun}: {schedule ? "…" : copy.noNextRun}
                </div>
              )}
            </div>
          </div>
        </SettingsRow>

        <SettingsRow
          title={copy.fields.condition}
          description={copy.fields.conditionHint}
          control={
            <Switch
              aria-label={copy.fields.condition}
              checked={form.conditionOn}
              onCheckedChange={(conditionOn) => set({ conditionOn })}
            />
          }
        >
          {form.conditionOn ? (
            <div className="mt-3 space-y-3 rounded-lg border border-border/60 bg-background/30 p-3">
              <div>
                <label htmlFor={`${id}-cond-summary`} className="block text-xs font-medium text-muted-foreground">
                  {copy.fields.conditionSummary}
                </label>
                <Input
                  id={`${id}-cond-summary`}
                  className="mt-1.5"
                  placeholder={copy.fields.conditionSummaryPlaceholder}
                  maxLength={160}
                  value={form.conditionSummary}
                  aria-invalid={Boolean(errors.conditionSummary) || undefined}
                  onChange={(event) => set({ conditionSummary: event.target.value })}
                />
                <FieldError message={errors.conditionSummary} />
              </div>

              <Labeled label={copy.fields.conditionMode}>
                <ToggleGroup
                  aria-label={copy.fields.conditionMode}
                  variant="segmented"
                  value={[form.conditionMode]}
                  onValueChange={(next) => {
                    const mode = CONDITION_MODES.find((entry) => entry === next[0]) as ConditionMode | undefined;
                    if (mode) set({ conditionMode: mode });
                  }}
                >
                  {CONDITION_MODES.map((mode) => (
                    <Toggle key={mode} value={mode}>
                      {copy.fields.conditionModes[mode]}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </Labeled>

              <div>
                <label htmlFor={`${id}-cond-command`} className="block text-xs font-medium text-muted-foreground">
                  {copy.fields.conditionCommand}
                </label>
                <p className="mt-0.5 text-xs text-muted-foreground">{copy.fields.conditionCommandHint}</p>
                <Textarea
                  id={`${id}-cond-command`}
                  translate="no"
                  className="mt-1.5 min-h-20 font-mono text-xs"
                  placeholder={copy.fields.conditionCommandPlaceholder}
                  value={form.conditionCommand}
                  aria-invalid={Boolean(errors.conditionCommand) || undefined}
                  onChange={(event) => set({ conditionCommand: event.target.value })}
                />
                <FieldError message={errors.conditionCommand} />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-2">
                    <label htmlFor={`${id}-cond-timeout`} className="text-xs text-muted-foreground">
                      {copy.fields.conditionTimeout}
                    </label>
                    <Input
                      id={`${id}-cond-timeout`}
                      nativeInput
                      type="number"
                      min={1}
                      max={60}
                      className="h-8 w-20"
                      value={form.conditionTimeoutSec}
                      aria-invalid={Boolean(errors.conditionTimeout) || undefined}
                      onChange={(event) => set({ conditionTimeoutSec: event.target.value })}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      aria-label={copy.fields.conditionPassOutput}
                      checked={form.conditionPassOutput}
                      onCheckedChange={(conditionPassOutput) => set({ conditionPassOutput })}
                    />
                    {copy.fields.conditionPassOutput}
                  </label>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={testingCondition || environmentId === null}
                  onClick={() => void testCondition()}
                >
                  {testingCondition ? <Spinner className="size-3.5" /> : <FlaskConicalIcon className="size-3.5" />}
                  {testingCondition ? copy.fields.conditionTesting : copy.fields.conditionTest}
                </Button>
              </div>
              <FieldError message={errors.conditionTimeout} />
              <ConditionTestPanel result={conditionTestResult} error={conditionTestError} lang={lang} />
            </div>
          ) : null}
        </SettingsRow>
      </SettingsSection>
      <div className="flex justify-end gap-2 px-3 sm:px-4">
        <Button variant="ghost" onClick={() => onDone(null)}>
          {copy.cancel}
        </Button>
        <Button disabled={saving} onClick={() => void save()}>
          {saving ? <Spinner className="size-3.5" /> : null}
          {task ? copy.save : copy.create}
        </Button>
      </div>
    </>
  );
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
