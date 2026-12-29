import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FlaskConicalIcon,
  FolderIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  MoreVerticalIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SparklesIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";

import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useNavigate } from "@tanstack/react-router";

import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { readLocalApi } from "../../localApi";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId, useEnvironments } from "../../state/environments";
import { isRubatoRequestError } from "../../state/rubatoHttp";
import {
  rubatoSchedule,
  callSchedule,
  type ConditionMode,
  type ConditionTestResult,
  type ScheduledTask,
  type ScheduleKind,
  type SchedulePreview,
  type ScheduleRun,
  type TaskList,
} from "../../state/rubatoSchedule";
import {
  agenda,
  agendaTime,
  chooseMachines,
  dualTime,
  moveSchedule,
  scheduleInZone,
  watchSchedules,
} from "@t3tools/shared/rubatoAgenda";
import { visibleMachines } from "../../lib/rubatoMachines";
import { useClientSettings } from "../../hooks/useSettings";
import { MemoryList, ListRow } from "./RubatoMemoryParts";
import { RubatoPageTabs, RubatoFilterBar, RubatoInactiveSection, RubatoStatusTag } from "./RubatoSettingsPatterns";
import { SettingsGroup } from "./SettingsGroup";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

import { cn } from "../../lib/utils";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { loadRubatoSessionPrompts, useRubatoSessionPromptLibrary } from "../chat/RubatoSessionPrompt";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuCheckboxItem, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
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
  classifyTask,
  conditionInputFromForm,
  copyFor,
  durationLabel,
  emptyForm,
  folderBasename,
  isCompletedOnceTask,
  formFieldOf,
  formFromTask,
  formatScheduleSummary,
  inputFromForm,
  intervalFromPreset,
  intervalPresetLabel,
  intervalPresetValue,
  isQuietConditionSkip,
  reasonLabel,
  runActions,
  runTimeLabel,
  scheduleFromForm,
  scheduleModels,
  statusLabel,
  systemPromptDisplay,
  targetLabel,
  taskHasRecentFailure,
  tildePath,
  validateForm,
  weekDayLabel,
  type FormErrors,
  type ScheduleLang,
  type SystemPromptLibraryStatus,
  type TaskForm,
} from "./RubatoScheduleSettings.logic";
import { SettingsPageContainer, SettingsRow } from "./settingsLayout";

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

async function confirm(message: string): Promise<boolean> {
  const answer = requestConfirmDialog(message, { variant: "destructive" });
  return answer ? await answer : window.confirm(message);
}

function ModelIcon({ slug }: { slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null;
}

type TagTone = "neutral" | "info" | "success" | "warning" | "error";

type Machine = ReturnType<typeof useEnvironments>["environments"][number];
type EnvironmentId = Machine["environmentId"];
type View =
  | { mode: "list" }
  | { mode: "detail"; owner: EnvironmentId; task: ScheduledTask }
  | { mode: "form"; owner: EnvironmentId; task: ScheduledTask | null };

function reportError(title: string, _cause: unknown) {
  toastManager.add({ type: "error", title });
}

export function RubatoScheduleSettingsPanel() {
  const lang = useScheduleLang();
  const ko = lang === "ko";
  const copy = copyFor(lang);
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const machines = visibleMachines(environments, environments, primary);
  const projects = useProjects();
  const [selected, select] = useState<readonly EnvironmentId[]>([]);
  const { ids, showOwner, showPicker, createOn } = chooseMachines(
    machines.map((m) => m.environmentId),
    selected,
    primary,
  );
  const [lists, setLists] = useState<Record<string, TaskList | null>>({});
  const [view, setView] = useState<View>({ mode: "list" });
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const [filter, setFilter] = useState("all");
  const [archive, setArchive] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const reload = () => setGeneration((n) => n + 1);
  const keys = JSON.stringify(
    (view.mode === "form" ? machines : machines.filter((m) => ids.includes(m.environmentId))).map((m) => [
      m.environmentId,
      m.connection.phase,
    ]),
  );
  useEffect(
    () =>
      watchSchedules(
        view.mode === "form" ? machines.map((m) => m.environmentId) : ids,
        rubatoSchedule,
        (id, list) => setLists((old) => ({ ...old, [id]: list })),
        () => document.visibilityState !== "hidden",
      ),
    [keys, generation],
  );
  const label = (id: EnvironmentId) => machines.find((m) => m.environmentId === id)?.label;
  const back = () => setView({ mode: "list" });
  const now = new Date(useRelativeTimeTick(30000));
  const titleOf = (owner: EnvironmentId, task: ScheduledTask) =>
    task.sendTo
      ? task.targetTitle || targetLabel(task.sendTo, lang)
      : (projects.find((p) => p.environmentId === owner && p.workspaceRoot === task.cwd)?.title ??
        folderBasename(task.cwd));
  if (view.mode === "form")
    return (
      <SettingsPageContainer>
        <TaskFormView
          owner={view.owner}
          task={view.task}
          machines={machines}
          lists={lists}
          primary={primary}
          lang={lang}
          onDone={(saved, target) => {
            if (!saved && view.task) {
              setView({ mode: "detail", task: view.task, owner: view.owner });
              return;
            }
            if (saved && target) {
              if (!ids.includes(target)) select([target]);
              setSearch("");
              setScope("all");
              setFilter("all");
              reload();
            }
            back();
          }}
        />
      </SettingsPageContainer>
    );
  if (view.mode === "detail") {
    const owner = view.owner;
    const list = lists[owner];
    const task = list?.tasks.find((t) => t.id === view.task.id);
    const act = async (fn: () => Promise<unknown>, failure: string) => {
      setBusy(true);
      try {
        await fn();
        reload();
      } catch (cause) {
        reportError(failure, cause);
      } finally {
        setBusy(false);
      }
    };
    const goBack = (
      <Button variant="ghost" size="sm" onClick={back}>
        <ChevronLeftIcon />
        {copy.back}
      </Button>
    );
    if (!task || !list)
      return (
        <SettingsPageContainer>
          {goBack}
          <p>{copy.loadFailed}</p>
        </SettingsPageContainer>
      );
    const complete = isCompletedOnceTask(task);
    const moved = task.movedTo;
    const run = (fromRunId?: string) =>
      act(() => rubatoSchedule.runNow(owner, task.id, fromRunId), copy.runFailed);
    return (
      <SettingsPageContainer>
        <div className="mx-auto w-full max-w-3xl space-y-5">
          {goBack}
          <div className="flex items-center gap-4">
            {task.sendTo ? (
              <MessageSquareIcon className="size-8 text-primary" />
            ) : (
              <FolderIcon className="size-8 text-primary" />
            )}
            <div className="min-w-0">
              <h2 translate="no" className="text-xl font-semibold wrap-anywhere">
                {task.name}
              </h2>
              <p className="text-sm text-muted-foreground">
                <span translate="no">
                  {titleOf(owner, task)}
                  {showPicker ? ` · ${label(owner)}` : ""}
                </span>{" "}
                · {formatScheduleSummary(task.schedule, now, lang)} {list.timeZone}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {moved ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const destination = machines.find((m) => m.environmentId === moved.destination);
                    if (!destination) throw new Error();
                    await moveSchedule(callSchedule, owner, destination.environmentId, task, {});
                    select([destination.environmentId]);
                    back();
                  }, copy.saveFailed)
                }
              >
                {ko ? "옮긴 작업 확인하기" : "Check moved task"}
              </Button>
            ) : (
              <>
                <Button onClick={() => setView({ mode: "form", owner, task })}>
                  {complete ? (ko ? "다시 예약하기" : "Schedule again") : copy.menu.edit}
                </Button>
                <Button variant="outline" disabled={busy || task.running} onClick={() => void run()}>
                  <PlayIcon />
                  {copy.runNow}
                </Button>
                {!complete && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act(() => rubatoSchedule.setEnabled(owner, task.id, !task.enabled), copy.toggleFailed)
                    }
                  >
                    {task.enabled ? (ko ? "일시 정지하기" : "Pause") : ko ? "재개하기" : "Resume"}
                  </Button>
                )}
                {showPicker && !complete && list.moveVersion === 1 && (
                  <Button
                    variant="outline"
                    disabled={task.running}
                    onClick={() => setView({ mode: "form", owner, task })}
                  >
                    {ko ? "옮기기" : "Move"}
                  </Button>
                )}
              </>
            )}
            <Menu>
              <MenuTrigger render={<Button variant="ghost" aria-label={copy.taskOptions(task.name)} />}>
                <MoreVerticalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem
                  onClick={() =>
                    void act(async () => {
                      if (await confirm(copy.deleteConfirm(task.name))) {
                        await rubatoSchedule.remove(owner, task.id);
                        back();
                      }
                    }, copy.deleteFailed)
                  }
                >
                  <Trash2Icon />
                  {copy.menu.delete}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          {task.enabled && (
            <p className="text-sm tabular-nums">
              {task.condition ? (ko ? "다음 확인" : "Next check") : copy.nextRun}　
              {dualTime(task.nextRunAt, lang, list.timeZone)}
            </p>
          )}
          <p translate="no" className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {task.prompt}
          </p>
          {task.condition && (
            <div className="text-sm text-muted-foreground">
              {copy.fields.condition} ·{" "}
              <span translate="no">{task.condition.summary ?? copy.conditionFallbackSummary}</span>
              {task.conditionState?.lastError && (
                <p className="text-destructive-foreground">{copy.conditionError}</p>
              )}
            </div>
          )}
          <RunHistory
            key={task.id}
            task={task}
            environmentId={owner}
            signal={list.revision}
            lang={lang}
            onRerun={(r) => void run(r.id)}
          />
        </div>
      </SettingsPageContainer>
    );
  }
  const query = search.trim().toLocaleLowerCase();
  const rows = agenda(
    ids.map((environmentId) => ({ environmentId, tasks: lists[environmentId]?.tasks ?? [] })),
    now,
  ).filter(
    ({ task, environmentId }) =>
      (scope === "all" || scope === classifyTask(task)) &&
      (filter === "all" || (filter === "conditional" ? !!task.condition : taskHasRecentFailure(task))) &&
      [task.name, titleOf(environmentId, task), task.prompt, task.condition?.summary, task.model, task.cwd]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query),
  );
  const loaded = ids.length > 0 && ids.every((id) => lists[id]);
  const empty = loaded && ids.every((id) => lists[id]?.tasks.length === 0);
  const create = (
    <Button size="sm" disabled={!createOn}
      onClick={() => createOn && setView({ mode: "form", owner: createOn, task: null })}>
      <PlusIcon aria-hidden="true" />
      {copy.newTask}
    </Button>
  );
  const sections = ko
    ? ["오늘", "내일", "이후", "일시 정지 및 완료"]
    : ["Today", "Tomorrow", "Later", "Paused and completed"];
  const row = ({ task, key, environmentId, section }: (typeof rows)[number]) => {
    const schedule = task.schedule;
    const repeat =
      schedule.kind === "interval"
        ? formatScheduleSummary(schedule, now, lang)
        : schedule.kind === "weekly"
          ? schedule.days.map((day) => weekDayLabel(day, lang)).join("·")
          : copy.kinds[schedule.kind];
    return (
      <ListRow
        key={key}
        className="items-center py-3 text-sm"
        onClick={() => setView({ mode: "detail", owner: environmentId, task })}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 @2xl:grid-cols-[minmax(0,1fr)_22%_14%_17%]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span translate="no" className="font-medium wrap-anywhere">
              {task.name}
            </span>
            {task.running ? (
              <RubatoStatusTag tone="info">{copy.status.running}</RubatoStatusTag>
            ) : taskHasRecentFailure(task) ? (
              <RubatoStatusTag tone="error">{copy.tags.recentFailure}</RubatoStatusTag>
            ) : task.condition ? (
              <RubatoStatusTag>{copy.tags.conditional}</RubatoStatusTag>
            ) : null}
          </div>
          <div
            translate="no"
            className="col-start-1 row-start-2 min-w-0 text-[13px] text-muted-foreground @2xl:col-auto @2xl:row-auto"
          >
            <div className="flex items-center gap-1.5">
              {task.sendTo ? (
                <MessageSquareIcon className="size-4 shrink-0" />
              ) : (
                <FolderIcon className="size-4 shrink-0" />
              )}
              <span className="truncate">{titleOf(environmentId, task)}</span>
            </div>
            {showOwner && <span className="block truncate text-xs">{label(environmentId)}</span>}
          </div>
          <span className="col-start-2 row-start-2 text-right text-[13px] text-muted-foreground @2xl:col-auto @2xl:row-auto @2xl:text-left">
            {repeat}
          </span>
          <span className="col-start-2 row-start-1 text-right font-medium tabular-nums @2xl:col-auto @2xl:row-auto">
            {section === 3
              ? task.movedTo
                ? ko
                  ? "옮김"
                  : "Moved"
                : isCompletedOnceTask(task)
                  ? copy.done
                  : ko
                    ? "일시 정지"
                    : "Paused"
              : agendaTime(task.nextRunAt, lang, section === 2)}
          </span>
        </div>
      </ListRow>
    );
  };
  const inactive = rows.filter((r) => r.section === 3);
  return (
    <SettingsPageContainer>
      <div className="@container space-y-5">
        <RubatoPageTabs
          ariaLabel={copy.pageTitle}
          items={[
            { value: "all", label: copy.tabs.all },
            { value: "personal", label: copy.tabs.personal },
            { value: "companion", label: copy.tabs.companion },
          ]}
          value={scope}
          onValueChange={setScope}
          actions={<>
            {showPicker && (
              <Menu>
                <MenuTrigger render={<Button variant="outline" size="sm" />}>
                  <span translate="no">
                    {ids.length === 1 ? label(ids[0]!) : ko ? `기기 ${ids.length}대` : `${ids.length} machines`}
                  </span>
                  <ChevronDownIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  {machines.map(({ environmentId: id, label: name }) => (
                    <MenuCheckboxItem
                      key={id}
                      closeOnClick={false}
                      checked={ids.includes(id)}
                      disabled={ids.length === 1 && ids.includes(id)}
                      onCheckedChange={(on) => select(on ? [...ids, id] : ids.filter((x) => x !== id))}
                    >
                      <span translate="no">{name}</span>
                      {lists[id] === null ? (ko ? "연결 안 됨" : "Unavailable") : lists[id]?.timeZone}
                    </MenuCheckboxItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
            {!empty && create}
          </>}
        />
        {!empty && <RubatoFilterBar
          ariaLabel={ko ? "작업 상태" : "Task status"}
          options={[
            { value: "all", label: copy.filters.all },
            { value: "conditional", label: copy.tags.conditional },
            { value: "failure", label: copy.tags.recentFailure },
          ]}
          value={filter}
          onValueChange={setFilter}
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder={copy.searchPlaceholder}
          clearSearchLabel={copy.clearSearch}
        />}
        {ids.map((id) =>
          lists[id] === null ? (
            <div
              key={id}
              role="alert"
              className="flex flex-wrap items-center gap-2 px-4 text-sm text-destructive-foreground"
            >
              {showPicker && <span translate="no">{label(id)}</span>}
              {copy.loadFailed}
              <Button size="sm" variant="ghost" onClick={reload}>
                {copy.retry}
              </Button>
            </div>
          ) : lists[id] && !lists[id].scheduler.running ? (
            <div key={id}>
              {showPicker && <span translate="no">{label(id)}</span>}
              <SchedulerOffBanner environmentId={id} lang={lang} onStarted={reload} />
            </div>
          ) : null,
        )}
        {ids.some((id) => lists[id] === undefined) && <Spinner />}
        {empty ? (
          <div className="flex flex-col items-center gap-3 px-4 py-14 text-center text-sm">
            <h2 className="font-semibold">{copy.emptyTitle}</h2>
            <p className="max-w-md text-balance text-muted-foreground">{copy.emptyBody}</p>
            {create}
          </div>
        ) : loaded && rows.length === 0 ? (
          <p className="py-14 text-center text-sm text-muted-foreground">{copy.filteredEmptyTitle}</p>
        ) : null}
        {sections.slice(0, 3).map((name, i) => {
          const group = rows.filter((r) => r.section === i);
          if (!group.length) return null;
          return (
            <section key={name}>
              <h3 className="mb-1 flex items-center gap-2 px-4 text-[13px] font-semibold text-primary">
                {name}
                <span className="font-normal text-muted-foreground">
                  {Number.isFinite(group[0]!.at) &&
                    new Intl.DateTimeFormat(ko ? "ko-KR" : "en-US", {
                      month: "short",
                      day: "numeric",
                      weekday: "short",
                    }).format(group[0]!.at)}
                </span>
                {rows[0] === group[0] && (
                  <span className="ml-auto font-normal text-muted-foreground">{copy.nextRun}</span>
                )}
              </h3>
              <MemoryList>{group.map(row)}</MemoryList>
            </section>
          );
        })}
        {inactive.length > 0 && (
          <RubatoInactiveSection
            title={sections[3]}
            count={inactive.length}
            open={archive || !!query}
            onOpenChange={setArchive}
          >
            <MemoryList>{inactive.map(row)}</MemoryList>
          </RubatoInactiveSection>
        )}
      </div>
    </SettingsPageContainer>
  );
}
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
      setFailure(copy.schedulerStartFailed);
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
        {failure ? <span className="text-destructive-foreground">{failure}</span> : null}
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
    <div className="space-y-1.5 rounded-lg border border-border/60 bg-background px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <RubatoStatusTag tone={tone}>{badgeText}</RubatoStatusTag>
        {result.matched && !result.error ? (
          <span className="text-muted-foreground">
            {result.wouldTrigger
              ? copy.conditionWouldRun
              : `${copy.conditionUnchanged} · ${copy.conditionWouldSkip}`}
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
          className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded border border-border/40 bg-background p-2 font-mono text-[11px] text-foreground/90"
        >
          {preview}
          {result.truncated ? "\n…(truncated)" : ""}
        </pre>
      ) : null}
    </div>
  );
}

function RunHistory({
  environmentId,
  task,
  lang,
  signal,
  onRerun,
}: {
  environmentId: EnvironmentId;
  task: ScheduledTask;
  lang: ScheduleLang;
  signal: number;
  onRerun: (run: ScheduleRun) => void;
}) {
  const copy = copyFor(lang);
  const [expanded, expand] = useState<string | null>(null);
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
        if (!cancelled) setError(copy.loadFailed);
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
        <ol className="space-y-1">
          {runs.map((run) => {
            const actions = runActions(run);
            const reason = reasonLabel(run, lang);
            const duration = durationLabel(run, nowMs, lang);
            const quietSkip = isQuietConditionSkip(run);
            return (
              <li
                key={run.id}
                className={cn(
                  "flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-sm",
                  quietSkip && "text-muted-foreground/80",
                )}
              >
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={expanded === run.id}
                  onClick={() => expand(expanded === run.id ? null : run.id)}
                >
                  <ChevronRightIcon className={cn("size-4", expanded === run.id && "rotate-90")} />
                  <span
                    className={
                      run.status === "failed"
                        ? "text-destructive-foreground"
                        : run.status === "running"
                          ? "text-primary"
                          : ""
                    }
                  >
                    {run.status === "running" ? <Spinner className="size-3" /> : null}
                    {statusLabel(run, lang)}
                  </span>
                </Button>
                <span className="min-w-0 flex-1">
                  <span className={cn(quietSkip ? "text-muted-foreground" : "text-foreground/90")}>
                    {run.trigger === "manual" ? `${copy.manual} · ` : ""}
                    {runTimeLabel(run, now, lang)}
                  </span>
                  {duration ? <span className="text-muted-foreground"> · {duration}</span> : null}
                  {expanded === run.id && run.model ? (
                    <span className="text-muted-foreground">
                      {" "}
                      · <span translate="no">{run.model}</span>
                    </span>
                  ) : null}
                  {reason && expanded === run.id ? (
                    <span
                      className={cn(
                        "line-clamp-3 block whitespace-pre-line",
                        run.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
                      )}
                    >
                      {reason}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {expanded === run.id && actions.openThread ? (
                    <Button size="xs" variant="ghost" onClick={() => void openThread(run)}>
                      <MessageSquareIcon className="size-3" />
                      {run.kind === "message" ? copy.openConversation : copy.openThread}
                    </Button>
                  ) : null}
                  {expanded === run.id && !task.movedTo && actions.rerun ? (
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

function FieldError({ message }: { message: string | undefined }) {
  return message ? <p className="mt-1.5 text-xs text-destructive-foreground">{message}</p> : null;
}

function TaskFormView({
  owner,
  task,
  machines,
  lists,
  primary,
  lang,
  onDone,
}: {
  owner: EnvironmentId;
  task: ScheduledTask | null;
  machines: readonly Machine[];
  lists: Record<string, TaskList | null>;
  primary: EnvironmentId | null;
  lang: ScheduleLang;
  onDone: (saved: ScheduledTask | null, target?: EnvironmentId) => void;
}) {
  const ko = lang === "ko";
  const [environmentId, changeEnvironment] = useState(owner);
  const links = useClientSettings((s) => s.rubatoWorkLocations);
  const current = machines.find((m) => m.environmentId === environmentId);
  const list = lists[environmentId];
  const home = list?.home ?? null;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const models = useMemo(
    () => scheduleModels(providers ?? [], current?.serverConfig?.settings.providerInstances),
    [providers, current?.serverConfig],
  );
  const promptLibrary = useRubatoSessionPromptLibrary(environmentId);
  const [promptLibraryStatus, setPromptStatus] = useState<SystemPromptLibraryStatus>("loading");
  useEffect(() => {
    let active = true;
    setPromptStatus("loading");
    void loadRubatoSessionPrompts(environmentId).then(
      () => {
        if (active) setPromptStatus("ready");
      },
      () => {
        if (active) setPromptStatus("error");
      },
    );
    return () => {
      active = false;
    };
  }, [environmentId]);
  const again = task && isCompletedOnceTask(task);
  const moving = task && !again && owner !== environmentId;
  const [advanced, showAdvanced] = useState(false);
  const copy = copyFor(lang);
  const id = useId();
  const [form, setForm] = useState<TaskForm>(() =>
    task
      ? { ...formFromTask(task, new Date()), ...(again ? { date: emptyForm(new Date()).date } : {}) }
      : emptyForm(new Date()),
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
      if ("kind" in patch || "everyHours" in patch || "everyMinutes" in patch || "windowOn" in patch)
        delete next.schedule;
      if ("windowStart" in patch || "windowEnd" in patch) delete next.window;
      if ("systemPromptMode" in patch || "systemPromptId" in patch) {
        delete next.systemPrompt;
        delete next.systemPromptText;
        delete next.systemPromptLabel;
      }
      return next;
    });
    if (
      "conditionCommand" in patch ||
      "conditionMode" in patch ||
      "conditionTimeoutSec" in patch ||
      "conditionOn" in patch
    ) {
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
    setPreview(null);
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
          setPreviewError(ko ? "실행 일정과 기기 연결을 확인하세요." : "Check the schedule and connection.");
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
  const project = projects.find((p) => p.workspaceRoot === form.cwd);
  const link = links.find((l) =>
    l.members.some((m) => m.environmentId === environmentId && m.projectId === project?.id),
  );
  const changeMachine = (next: Machine) => {
    const destination = next.environmentId;
    if (destination === environmentId) return;
    const matching = allProjects.find(
      (p) =>
        p.environmentId === destination &&
        link?.members.some((m) => m.environmentId === destination && m.projectId === p.id),
    );
    set({
      cwd: matching?.workspaceRoot ?? "",
      ...scheduleInZone(
        form,
        preview?.nextRunAt ?? task?.nextRunAt ?? null,
        list?.timeZone,
        lists[destination]?.timeZone,
      ),
    });
    setOtherFolder(false);
    setConditionTestResult(null);
    setPreview(null);
    changeEnvironment(destination);
  };
  const targets = new Map(list?.targets?.map((entry) => [entry.sendTo, entry.title]));
  if (task?.sendTo && !moving && owner === environmentId)
    targets.set(task.sendTo, task.targetTitle || targetLabel(task.sendTo, lang));
  const destination =
    form.destination === "session"
      ? "session"
      : form.destination === "companion"
        ? "companion"
        : form.conversation;
  const availablePrompts = useMemo(() => promptLibrary.filter((entry) => !entry.missing), [promptLibrary]);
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
      if (form.conditionOn || form.systemPromptMode !== "default") showAdvanced(true);
      return;
    }
    setSaving(true);
    try {
      if (moving && task) {
        const result = await moveSchedule(callSchedule, owner, environmentId, task, input, true);
        const when = dualTime(result.nextRunAt, lang, list?.timeZone);
        const question = ko
          ? `${current?.label} 기기로 옮길까요? 다음 실행: ${when}\n이전 실행 기록은 원래 기기에 남습니다.`
          : `Move to ${current?.label}? Next run: ${when}\nHistory stays on the original machine.`;
        if (!(await (requestConfirmDialog(question) ?? window.confirm(question)))) return;
        onDone(await moveSchedule(callSchedule, owner, environmentId, task, input), environmentId);
      } else {
        const saved =
          task && !again
            ? await rubatoSchedule.update(environmentId, task.id, input)
            : await rubatoSchedule.create(environmentId, input);
        onDone(saved, environmentId);
      }
    } catch (cause) {
      const field = isRubatoRequestError(cause) ? formFieldOf(cause.field) : null;
      if (field)
        setErrors({ [field]: ko ? "실행 일정과 기기 연결을 확인하세요." : "Check the schedule and connection." });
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
        ...(task && !moving ? { taskId: task.id } : {}),
      });
      setConditionTestResult(res);
    } catch (cause) {
      setConditionTestResult(null);
      setConditionTestError(copy.conditionTestFailed);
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
                  {timeInput(
                    `${copy.fields.window} start`,
                    form.windowStart,
                    (windowStart) => set({ windowStart }),
                    Boolean(errors.window),
                  )}
                  <span className="text-xs text-muted-foreground">{copy.fields.windowTo}</span>
                  {timeInput(
                    `${copy.fields.window} end`,
                    form.windowEnd,
                    (windowEnd) => set({ windowEnd }),
                    Boolean(errors.window),
                  )}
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
  const unavailable = !list || !current || (moving && (lists[owner]?.moveVersion !== 1 || list.moveVersion !== 1));
  const mismatch = (message && !targets.has(destination)) || (!message && form.model && !model);
  return (
    <div className="mx-auto w-full max-w-2xl space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="ghost" disabled={saving} onClick={() => onDone(null)}>
          {copy.cancel}
        </Button>
        <h2 className="mr-auto text-xl font-semibold">
          {moving ? (ko ? "작업 옮기기" : "Move task") : task && !again ? copy.editTitle : copy.createTitle}
        </h2>
        <Button disabled={saving || !!unavailable || !!mismatch || !preview} onClick={() => void save()}>
          {saving && <Spinner />}
          {moving ? (ko ? "옮기기" : "Move") : task && !again ? copy.save : copy.create}
        </Button>
      </div>
      {unavailable && list !== undefined && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {ko ? "기기 연결과 앱 버전을 확인하세요." : "Check the connection and app version."}
        </p>
      )}
      {mismatch && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {ko
            ? "이 기기에서 사용할 대화나 모델을 다시 선택하세요."
            : "Choose a conversation or model available on this machine."}
        </p>
      )}
      <SettingsGroup>
        <SettingsRow
          title={<label htmlFor={`${id}-name`}>{copy.fields.name}</label>}
          control={
            <Input
              id={`${id}-name`}
              maxLength={80}
              placeholder={copy.fields.namePlaceholder}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          }
        >
          {" "}
          <FieldError message={errors.name} />{" "}
        </SettingsRow>
        <SettingsRow
          title={ko ? "실행 대상" : "Destination"}
          control={
            <Select
              value={destination}
              onValueChange={(value) => {
                if (typeof value === "string")
                  set({
                    destination:
                      value === "session" ? "session" : value === "companion" ? "companion" : "conversation",
                    conversation: value,
                  });
              }}
            >
              <SelectTrigger size="sm" aria-label={copy.fields.action}>
                <SelectValue>
                  {message ? (
                    <span translate="no">{targets.get(destination) ?? copy.existingConversation}</span>
                  ) : (
                    copy.destinations.session
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="session">{copy.destinations.session}</SelectItem>
                {[...targets].map(([value, title]) => (
                  <SelectItem key={value} value={value}>
                    <span translate="no">{title}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        {form.destination === "session" ? (
          <SettingsRow title={copy.fields.project}>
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
                  <SelectTrigger size="sm" className="min-w-0 max-w-full" aria-label={copy.fields.project}>
                    <SelectValue>
                      {otherFolder
                        ? copy.fields.otherFolder
                        : (projects.find((project) => project.workspaceRoot === form.cwd)?.title ??
                          (form.cwd ? (
                            tildePath(form.cwd, home)
                          ) : (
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
                  {window.desktopBridge && environmentId === primary ? (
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
        >
          <Textarea
            id={`${id}-prompt`}
            className="mt-2 min-h-16"
            placeholder={message ? copy.fields.messagePlaceholder : copy.fields.promptPlaceholder}
            value={form.prompt}
            aria-invalid={Boolean(errors.prompt) || undefined}
            onChange={(event) => set({ prompt: event.target.value })}
          />
          <FieldError message={errors.prompt} />
        </SettingsRow>
      </SettingsGroup>
      <h3 className="px-4 text-sm font-semibold">{ko ? "실행 일정" : "Schedule"}</h3>
      <SettingsGroup>
        {machines.length > 1 && (
          <SettingsRow
            title={ko ? "실행 환경" : "Run on"}
            control={
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  const next = machines.find((m) => m.environmentId === value);
                  if (next) changeMachine(next);
                }}
              >
                <SelectTrigger size="sm" aria-label={ko ? "실행 환경 선택하기" : "Choose environment"}>
                  <SelectValue>
                    <span translate="no">{current?.label}</span>{" "}
                    {link?.preferred.environmentId === environmentId && (
                      <span className="text-xs text-primary">{ko ? "프로젝트 기본" : "Project default"}</span>
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  {machines.map((m) => (
                    <SelectItem
                      key={m.environmentId}
                      value={m.environmentId}
                      disabled={lists[m.environmentId] === null}
                    >
                      <span translate="no">{m.label}</span>{" "}
                      {link?.preferred.environmentId === m.environmentId
                        ? ko
                          ? "프로젝트 기본"
                          : "Project default"
                        : ""}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        )}
        <SettingsRow
          title={copy.fields.schedule}
          control={
            <Select
              value={form.kind}
              onValueChange={(value) => {
                const kind = KINDS.find((k) => k === value);
                if (kind) set({ kind });
              }}
            >
              <SelectTrigger size="sm" aria-label={copy.fields.schedule}>
                <SelectValue>{copy.kinds[form.kind]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                {KINDS.map((k) => (
                  <SelectItem value={k} key={k}>
                    {copy.kinds[k]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <div className="space-y-2 px-4 py-3 text-sm">
          {scheduleInputs}
          {list?.timeZone && list.timeZone !== Intl.DateTimeFormat().resolvedOptions().timeZone && (
            <p className="text-xs text-muted-foreground">
              {ko ? "실행 기기 시간대" : "Machine time zone"} · {list.timeZone}
            </p>
          )}
          <FieldError message={scheduleError ?? previewError ?? undefined} />
          <div className="text-[13px] text-muted-foreground tabular-nums">
            {copy.nextRun}　{preview ? dualTime(preview.nextRunAt, lang, preview.timeZone) : "…"}
          </div>
        </div>
      </SettingsGroup>
      <Collapsible open={advanced} onOpenChange={showAdvanced}>
        <CollapsibleTrigger className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-sm font-medium">
          <ChevronRightIcon className={cn("size-4", advanced && "rotate-90")} />
          {ko ? "고급" : "Advanced"}
          <span className="ml-auto text-xs text-muted-foreground">
            {!message && `${copy.fields.model} · ${copy.fields.systemPrompt} · `}
            {form.conditionOn ? copy.tags.conditional : copy.fields.condition}
          </span>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <SettingsGroup>
            {message ? null : (
              <SettingsRow title={copy.fields.model} description={copy.fields.modelHint}>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Select
                    value={form.model ?? DEFAULT}
                    onValueChange={(next) => {
                      if (typeof next !== "string") return;
                      const slug = next === DEFAULT ? null : next;
                      const levels = models.find((entry) => entry.slug === slug)?.reasoning ?? [];
                      set({
                        model: slug,
                        thinking: levels.some((level) => level.id === form.thinking) ? form.thinking : null,
                      });
                    }}
                  >
                    <SelectTrigger size="sm" className="min-w-0 max-w-full" aria-label={copy.fields.model}>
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
                          {model.reasoning.find((level) => level.id === form.thinking)?.label ??
                            copy.fields.defaultThinking}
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
                    <SelectTrigger size="sm" className="min-w-0 max-w-full" aria-label={copy.fields.systemPrompt}>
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
                            <span
                              className={cn(
                                "truncate",
                                selectedPromptDisplay?.status !== "ok" && "text-destructive-foreground",
                              )}
                            >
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
                    <div className="space-y-3 rounded-lg border border-border/60 bg-background p-3">
                      <div>
                        <label
                          htmlFor={`${id}-sp-label`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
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
                        <label
                          htmlFor={`${id}-sp-text`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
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
                <div className="mt-3 space-y-3 rounded-lg border border-border/60 bg-background p-3">
                  <div>
                    <label
                      htmlFor={`${id}-cond-summary`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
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
                        const mode = CONDITION_MODES.find((entry) => entry === next[0]) as
                          | ConditionMode
                          | undefined;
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
                    <label
                      htmlFor={`${id}-cond-command`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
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
                      {testingCondition ? (
                        <Spinner className="size-3.5" />
                      ) : (
                        <FlaskConicalIcon className="size-3.5" />
                      )}
                      {testingCondition ? copy.fields.conditionTesting : copy.fields.conditionTest}
                    </Button>
                  </div>
                  <FieldError message={errors.conditionTimeout} />
                  <ConditionTestPanel result={conditionTestResult} error={conditionTestError} lang={lang} />
                </div>
              ) : null}
            </SettingsRow>
          </SettingsGroup>
        </CollapsiblePanel>
      </Collapsible>
    </div>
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
