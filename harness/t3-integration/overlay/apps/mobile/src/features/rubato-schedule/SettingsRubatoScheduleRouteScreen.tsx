import { companionModelAccounts, scheduledAgyModelSlug } from "@t3tools/shared/rubatoCompanionModelChoice";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { buildModelOptions } from "../../lib/modelOptions";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { scheduleApi } from "./scheduleApi";
import {
  classifyTask,
  copyFor,
  filterTasks,
  folderBasename,
  formatRelativeTime,
  targetLabel,
} from "./scheduleLogic";
import { ScheduleStatusTag } from "./ScheduleStatusTag";
import type {
  ScheduledTask,
  ScheduleLang,
  ScheduleModelChoice,
  ScheduleStatusFilter,
  TaskList,
} from "./scheduleTypes";
import { TaskDetailSheet } from "./TaskDetailSheet";
import { TaskEditorSheet, type ProjectChoice } from "./TaskEditorSheet";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };
const POLL_INTERVAL_MS = 5_000;

export function SettingsRubatoScheduleRouteScreen(props: { readonly initialCreate?: boolean } = {}) {
  const locale = useLocale();
  const lang: ScheduleLang = locale.startsWith("ko") ? "ko" : "en";
  const copy = copyFor(lang);
  const insets = useSafeAreaInsets();
  const { availableTargets, selectedTargets } = useSettingsEnvironmentFilter();
  const envMenu = useSettingsEnvironmentMenu();
  const target = selectedTargets[0] ?? availableTargets[0] ?? null;
  const environmentId = target?.environmentId ?? null;

  const allProjects = useProjects();
  const serverConfig = useEnvironmentServerConfig(environmentId);

  const projects = useMemo<readonly ProjectChoice[]>(() => {
    if (!environmentId) return [];
    const seen = new Set<string>();
    const out: ProjectChoice[] = [];
    for (const project of allProjects) {
      if (project.environmentId !== environmentId || seen.has(project.workspaceRoot)) continue;
      seen.add(project.workspaceRoot);
      out.push({ title: project.title, workspaceRoot: project.workspaceRoot });
    }
    return out;
  }, [allProjects, environmentId]);

  const models = useMemo<readonly ScheduleModelChoice[]>(() => {
    if (!serverConfig) return [];
    const options = buildModelOptions(serverConfig, null, undefined, null).filter(
      (option) => !option.isHidden && !option.isUnavailable,
    );
    const instances = serverConfig.settings.providerInstances;
    const agyAccounts = new Set(companionModelAccounts(serverConfig.providers, instances).map((account) => account.instanceId));
    const seen = new Set<string>();
    const out: ScheduleModelChoice[] = [];
    for (const option of options) {
      const { instanceId, model } = option.selection;
      // The scheduler runs the engine, not the T3 provider instance used by the composer.
      const slug = option.providerDriver === "rubato-pi" ? model
        : option.providerDriver === "antigravity" && agyAccounts.has(instanceId)
          ? scheduledAgyModelSlug(instanceId, model, instances) : null;
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      out.push({
        slug,
        name: option.shortName || option.label,
        providerLabel: option.providerLabel,
      });
    }
    return out;
  }, [serverConfig]);

  const modelNameOf = useCallback(
    (slug: string | null) =>
      slug === null ? copy.fields.defaultModel : (models.find((m) => m.slug === slug)?.name ?? slug),
    [copy.fields.defaultModel, models],
  );

  const [list, setList] = useState<TaskList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>("active");
  const [search, setSearch] = useState("");
  const [startingScheduler, setStartingScheduler] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<{ open: true; task: ScheduledTask | null } | null>(
    props.initialCreate ? { open: true, task: null } : null,
  );
  const [revisionSignal, setRevisionSignal] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const revisionRef = useRef<number | null>(null);
  const searchRef = useRef<TextInputInstance | null>(null);

  const load = useCallback(async () => {
    if (!environmentId) return;
    try {
      const next = await scheduleApi.list(environmentId);
      revisionRef.current = next.revision;
      setList(next);
      setLoadError(null);
      setNowMs(Date.now());
      setRevisionSignal((n) => n + 1);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : copy.loadFailed);
    }
  }, [environmentId, copy.loadFailed]);

  useEffect(() => {
    setList(null);
    setLoadError(null);
    setBannerError(null);
    setSelectedTaskId(null);
    revisionRef.current = null;
    if (environmentId) void load();
  }, [environmentId, load]);

  useEffect(() => {
    if (!environmentId) return;
    let active = AppState.currentState === "active";
    const sub = AppState.addEventListener("change", (state) => {
      active = state === "active";
      if (active) void load();
    });
    const timer = setInterval(() => {
      if (!active) return;
      void scheduleApi.revision(environmentId, { waitForConnectionMs: 0 }).then(
        (next) => {
          if (next.revision !== revisionRef.current) void load();
        },
        () => undefined,
      );
    }, POLL_INTERVAL_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [environmentId, load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const replaceTask = useCallback((updated: ScheduledTask) => {
    setList((current) =>
      current
        ? { ...current, tasks: current.tasks.map((entry) => (entry.id === updated.id ? updated : entry)) }
        : current,
    );
  }, []);

  const handleToggleEnabled = useCallback(
    async (task: ScheduledTask, enabled: boolean) => {
      if (!environmentId) return;
      replaceTask({ ...task, enabled });
      setBannerError(null);
      try {
        replaceTask(await scheduleApi.setEnabled(environmentId, task.id, enabled));
      } catch (error) {
        replaceTask(task);
        setBannerError(error instanceof Error ? error.message : copy.toggleFailed);
        throw error;
      }
    },
    [environmentId, replaceTask, copy.toggleFailed],
  );

  const handleRunNow = useCallback(
    async (task: ScheduledTask, fromRunId?: string) => {
      if (!environmentId) return;
      setBannerError(null);
      await scheduleApi.runNow(environmentId, task.id, fromRunId);
      void load();
    },
    [environmentId, load],
  );

  const handleDelete = useCallback(
    async (task: ScheduledTask): Promise<boolean> => {
      if (!environmentId) return false;
      setBannerError(null);
      await scheduleApi.remove(environmentId, task.id);
      setList((current) =>
        current ? { ...current, tasks: current.tasks.filter((entry) => entry.id !== task.id) } : current,
      );
      void load();
      return true;
    },
    [environmentId, load],
  );

  const handleStartScheduler = useCallback(async () => {
    if (!environmentId) return;
    setStartingScheduler(true);
    setBannerError(null);
    try {
      await scheduleApi.startScheduler(environmentId);
      await load();
    } catch (error) {
      setBannerError(error instanceof Error ? error.message : copy.schedulerStartFailed);
    }
    setStartingScheduler(false);
  }, [environmentId, load, copy.schedulerStartFailed]);

  const filtered = useMemo(
    () =>
      filterTasks(list?.tasks ?? [], {
        status: statusFilter,
        search,
        home: list?.home ?? null,
        lang,
      }),
    [list?.tasks, list?.home, statusFilter, search, lang],
  );

  const personalTasks = useMemo(() => filtered.filter((t) => classifyTask(t) === "personal"), [filtered]);
  const companionTasks = useMemo(() => filtered.filter((t) => classifyTask(t) === "companion"), [filtered]);
  const selectedTask = useMemo(
    () => list?.tasks.find((task) => task.id === selectedTaskId) ?? null,
    [list?.tasks, selectedTaskId],
  );

  const filterOptions = useMemo(
    () =>
      (["active", "inactive", "all"] as const).map((value) => ({
        value,
        label: copy.filters[value],
      })),
    [copy.filters],
  );

  const renderTaskRow = (task: ScheduledTask, index: number) => {
    const origin = task.sendTo ? targetLabel(task.sendTo, lang) : folderBasename(task.cwd);
    const nextText =
      task.enabled && task.nextRunAt ? formatRelativeTime(task.nextRunAt, nowMs, lang) : copy.fields.noNextRun;
    const lastFailed = task.lastRun?.status === "failed";
    const isRunning = task.running || task.lastRun?.status === "running";
    const subtitleParts = [task.summary, origin, nextText].filter(Boolean);

    return (
      <View key={task.id} className="border-border-subtle" style={index > 0 ? HAIRLINE_TOP : undefined}>
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={task.name}
          onPress={() => setSelectedTaskId(task.id)}
          className="bg-grouped-card"
        >
          <View className="flex-row items-center gap-3 px-4 py-3">
            <View className="min-w-0 flex-1 gap-1">
              <View className="flex-row items-center gap-2">
                <Text textRole="body" numberOfLines={1} className="min-w-0 shrink font-t3-medium text-foreground">
                  {task.name}
                </Text>
                {isRunning ? (
                  <ScheduleStatusTag label={copy.status.running} tone="info" />
                ) : lastFailed ? (
                  <ScheduleStatusTag label={copy.status.failed} tone="danger" />
                ) : task.condition ? (
                  <ScheduleStatusTag label={copy.tags.conditional} tone="neutral" />
                ) : null}
              </View>
              <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted tabular-nums">
                {subtitleParts.join(" · ")}
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel={task.name}
              value={task.enabled}
              onValueChange={(next) => {
                void handleToggleEnabled(task, next).catch(() => undefined);
              }}
            />
          </View>
        </RowPressable>
      </View>
    );
  };

  const hasAnyTasks = Boolean(list && list.tasks.length > 0);

  return (
    <SettingsScreen
      title={copy.title}
      menus={availableTargets.length > 1 ? [envMenu] : undefined}
      actions={
        environmentId
          ? [
              {
                accessibilityLabel: copy.newTask,
                icon: "plus",
                onPress: () => setEditorState({ open: true, task: null }),
              },
            ]
          : undefined
      }
      refresh={
        environmentId
          ? {
              accessibilityLabel: copy.refresh,
              disabled: refreshing,
              onPress: () => void onRefresh(),
            }
          : undefined
      }
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
        refreshControl={
          environmentId ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
        }
      >
        {environmentId === null ? (
          <EmptyState title={copy.noComputerTitle} detail={copy.noComputerDetail} />
        ) : (
          <>
            {list && !list.scheduler.running ? (
              <View className="gap-2">
                <Notice message={`${copy.schedulerOffTitle}. ${copy.schedulerOffDetail}`} icon="exclamationmark.triangle" />
                <Button
                  tone="secondary"
                  size="compact"
                  label={startingScheduler ? copy.startingScheduler : copy.startScheduler}
                  loading={startingScheduler}
                  onPress={() => void handleStartScheduler()}
                />
              </View>
            ) : null}

            {bannerError ? (
              <Notice tone="danger" message={bannerError} onDismiss={() => setBannerError(null)} />
            ) : null}

            {hasAnyTasks ? (
              <View className="gap-3">
                <SegmentedControl
                  options={filterOptions}
                  selected={statusFilter}
                  onSelect={setStatusFilter}
                  size="compact"
                />
                <View className="flex-row">
                  <SearchField
                    inputRef={searchRef}
                    autoFocus={false}
                    accessibilityLabel={copy.searchPlaceholder}
                    clearAccessibilityLabel={copy.clearSearch}
                    placeholder={copy.searchPlaceholder}
                    value={search}
                    onChangeText={setSearch}
                  />
                </View>
              </View>
            ) : null}

            {loadError ? (
              <View className="gap-3">
                <Notice tone="danger" message={`${copy.loadFailed}: ${loadError}`} />
                <Button tone="secondary" label={copy.retry} onPress={() => void onRefresh()} />
              </View>
            ) : list === null ? (
              <View className="flex-row items-center justify-center gap-2 py-12">
                <AppActivityIndicator />
                <Text textRole="footnote" className="text-foreground-muted">
                  {copy.loading}
                </Text>
              </View>
            ) : list.tasks.length === 0 ? (
              <EmptyState
                title={copy.emptyTitle}
                detail={copy.emptyDetail}
                actionLabel={copy.newTask}
                onAction={() => setEditorState({ open: true, task: null })}
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                variant="plain"
                title={copy.filteredEmptyTitle}
                detail={copy.filteredEmptyDetail}
                actionLabel={copy.resetFilters}
                onAction={() => {
                  setStatusFilter("all");
                  setSearch("");
                }}
              />
            ) : (
              <View className="gap-5">
                {personalTasks.length > 0 ? (
                  <SettingsSection title={copy.sections.personal}>
                    {personalTasks.map((task, index) => renderTaskRow(task, index))}
                  </SettingsSection>
                ) : null}
                {companionTasks.length > 0 ? (
                  <SettingsSection title={copy.sections.companion}>
                    {companionTasks.map((task, index) => renderTaskRow(task, index))}
                  </SettingsSection>
                ) : null}
              </View>
            )}
          </>
        )}
      </ScrollView>

      {environmentId && selectedTask ? (
        <TaskDetailSheet
          environmentId={environmentId}
          task={selectedTask}
          home={list?.home ?? null}
          lang={lang}
          modelName={modelNameOf(selectedTask.model)}
          revisionSignal={revisionSignal}
          onClose={() => setSelectedTaskId(null)}
          onToggleEnabled={handleToggleEnabled}
          onRunNow={handleRunNow}
          onEdit={(task) => {
            setSelectedTaskId(null);
            setEditorState({ open: true, task });
          }}
          onDelete={handleDelete}
        />
      ) : null}

      {environmentId && editorState?.open ? (
        <TaskEditorSheet
          environmentId={environmentId}
          task={editorState.task}
          projects={projects}
          models={models}
          home={list?.home ?? null}
          lang={lang}
          onClose={() => setEditorState(null)}
          onSaved={(saved) => {
            setEditorState(null);
            setSelectedTaskId(saved.id);
            void load();
          }}
        />
      ) : null}
    </SettingsScreen>
  );
}

/** Route entry for `settings/scheduled-tasks/new`: opens the create sheet on mount. */
export function SettingsRubatoScheduleNewRouteScreen() {
  return <SettingsRubatoScheduleRouteScreen initialCreate />;
}
