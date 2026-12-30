import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { agenda, agendaTime, chooseMachines, watchSchedules, moveSchedule } from "@t3tools/shared/rubatoAgenda";
import { useEnvironments } from "../../state/environments";
import { useLocale } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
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

import { buildModelOptions } from "../../lib/modelOptions";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";

import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { callScheduleAction, scheduleApi } from "./scheduleApi";
import {
  formatScheduleSummary,
  copyFor,
  folderBasename,
  scheduleModelChoices,
  targetLabel,
} from "./scheduleLogic";
import { ScheduleStatusTag } from "./ScheduleStatusTag";
import type { ScheduledTask, ScheduleLang, ScheduleModelChoice, TaskList } from "./scheduleTypes";
import { TaskDetailSheet } from "./TaskDetailSheet";
import { TaskEditorSheet, type ProjectChoice } from "./TaskEditorSheet";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };

export function SettingsRubatoScheduleRouteScreen(props: { readonly initialCreate?: boolean } = {}) {
  const locale = useLocale();
  const lang: ScheduleLang = locale.startsWith("ko") ? "ko" : "en";
  const copy = copyFor(lang);
  const insets = useSafeAreaInsets();
  const ko = lang === "ko";
  const { environments } = useEnvironments();
  const { availableTargets, selectedTargets, selectedIds, selectOnly } = useSettingsEnvironmentFilter();
  const envMenu = useSettingsEnvironmentMenu({ projects: false });
  const ids = selectedTargets.map((target) => target.environmentId);
  const offline = environments.filter(
    (m) => (!selectedIds || selectedIds.has(m.environmentId)) && m.connection.phase !== "connected",
  );
  const { createOn } = chooseMachines(
    availableTargets.map((m) => m.environmentId),
    ids,
    availableTargets[0]?.environmentId,
  );
  const [lists, setLists] = useState<Record<string, TaskList | null>>({});
  const [generation, refresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const searchRef = useRef<TextInputInstance | null>(null);
  const [archive, setArchive] = useState(false);
  const [detail, inspect] = useState<{ owner: EnvironmentId; id: string } | null>(null);
  const [editor, edit] = useState<{
    owner: EnvironmentId;
    target: EnvironmentId;
    task: ScheduledTask | null;
  } | null>(null);
  const [failure, setFailure] = useState(false);
  const open = (owner: EnvironmentId, task: ScheduledTask | null) => {
    inspect(null);
    edit({ owner, target: owner, task });
  };
  const initial = useRef(props.initialCreate);
  useEffect(() => {
    if (initial.current && createOn) {
      initial.current = false;
      edit({ owner: createOn, target: createOn, task: null });
    }
  }, [createOn]);
  const focused = useIsFocused();
  const watched = editor ? availableTargets.map((m) => m.environmentId) : ids;
  const watchedKey = JSON.stringify(watched);
  useEffect(() => {
    if (!focused) return;
    return watchSchedules(
      watched,
      scheduleApi,
      (id, list) => {
        setLists((old) => ({ ...old, [id]: list }));
        setRefreshing(false);
      },
      () => AppState.currentState !== "background",
    );
  }, [focused, watchedKey, generation]);
  const reload = () => {
    setFailure(false);
    refresh((n) => n + 1);
  };
  const onRefresh = () => {
    setRefreshing(true);
    reload();
  };
  const environmentId = editor?.target ?? detail?.owner ?? createOn ?? null;
  const label = (id: EnvironmentId) => environments.find((m) => m.environmentId === id)?.label;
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
    return scheduleModelChoices(
      buildModelOptions(serverConfig, null, undefined, null),
      serverConfig.providers,
      serverConfig.settings.providerInstances,
    );
  }, [serverConfig]);

  const rows = agenda(ids.map((id) => ({ environmentId: id, tasks: lists[id]?.tasks ?? [] }))).filter(({ task }) =>
    [task.name, task.targetTitle, task.cwd, task.prompt, task.condition?.summary, task.model]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const sections = ko
    ? ["오늘", "내일", "이후", "일시 정지 및 완료"]
    : ["Today", "Tomorrow", "Later", "Paused and completed"];
  const current = detail && lists[detail.owner]?.tasks.find((task) => task.id === detail.id);
  const multi = environments.length > 1;
  const hasRows = rows.length > 0;
  return (
    <SettingsScreen
      title={copy.title}
      menus={availableTargets.length > 1 ? [envMenu] : undefined}
      actions={
        createOn
          ? [{ accessibilityLabel: copy.newTask, icon: "plus", onPress: () => open(createOn, null) }]
          : undefined
      }
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-5 px-5 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
        refreshControl={ids.length ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}
      >
        {multi && (
          <Text textRole="footnote" className="text-foreground-muted">
            {selectedTargets.map((t) => t.label).join(" · ")}
          </Text>
        )}
        {hasRows || search ? (
          <View className="min-h-11 flex-row">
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
        ) : null}
        {!ids.length && <EmptyState title={copy.noComputerTitle} detail={copy.noComputerDetail} />}
        {failure && (
          <Notice tone="danger" message={copy.schedulerStartFailed} onDismiss={() => setFailure(false)} />
        )}
        {offline.map((machine) => (
          <Notice key={machine.environmentId} message={`${machine.label} · ${copy.loadFailed}`} />
        ))}
        {ids.map((id) => {
          const list = lists[id];
          if (list === undefined) return <AppActivityIndicator key={id} />;
          if (list?.scheduler.running) return null;
          return (
            <View key={id} className="gap-2">
              <Notice
                tone="danger"
                message={[multi ? label(id) : null, list ? copy.schedulerOffTitle : copy.loadFailed]
                  .filter(Boolean)
                  .join(" · ")}
              />
              <Button
                tone="secondary"
                label={list ? copy.startScheduler : copy.retry}
                onPress={() =>
                  list ? void scheduleApi.startScheduler(id).then(reload, () => setFailure(true)) : reload()
                }
              />
            </View>
          );
        })}
        {!hasRows && ids.length > 0 && !offline.length && ids.every((id) => lists[id]) && (
          <EmptyState
            title={search ? copy.filteredEmptyTitle : copy.emptyTitle}
            detail={search ? copy.filteredEmptyDetail : copy.emptyDetail}
          />
        )}
        {sections.map((name, index) => {
          const group = rows.filter((r) => r.section === index);
          if (!group.length) return null;
          return (
            <View key={name}>
              {index === 3 ? (
                <RowPressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: archive || !!search }}
                  onPress={() => setArchive(!archive)}
                  className="min-h-11 justify-center"
                >
                  <Text textRole="body" className="text-foreground-muted">
                    {archive || search ? "⌄" : "›"}　{name}　{group.length}
                  </Text>
                </RowPressable>
              ) : (
                <Text textRole="footnote" className="font-t3-medium text-primary-text">
                  {name}
                </Text>
              )}
              {(index !== 3 || archive || search) &&
                group.map(({ task, key, environmentId: owner }, i) => {
                  const origin = task.sendTo
                    ? task.targetTitle || targetLabel(task.sendTo, lang)
                    : (allProjects.find((p) => p.environmentId === owner && p.workspaceRoot === task.cwd)?.title ??
                      folderBasename(task.cwd));
                  const when = task.enabled
                    ? agendaTime(task.nextRunAt, lang, index === 2)
                    : task.movedTo
                      ? ko
                        ? "옮김"
                        : "Moved"
                      : task.schedule.kind === "once" && task.lastRun
                        ? ko
                          ? "완료"
                          : "Done"
                        : copy.filters.inactive;
                  const cycle =
                    task.schedule.kind === "interval"
                      ? formatScheduleSummary(task.schedule, lang)
                      : task.schedule.kind === "weekly"
                        ? task.schedule.days.map((d) => copy.weekdaysShort[d]).join("·")
                        : copy.kinds[task.schedule.kind];
                  const summary = [origin, cycle, ids.length + offline.length > 1 ? label(owner) : null]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <View key={key} className="border-border-subtle" style={i > 0 ? HAIRLINE_TOP : undefined}>
                      <RowPressable
                        accessibilityRole="button"
                        onPress={() => inspect({ owner, id: task.id })}
                        className="min-h-11 gap-1 py-3"
                      >
                        <View className="flex-row flex-wrap items-start justify-between gap-2">
                          <Text textRole="body" className="shrink font-t3-medium text-foreground">
                            {task.name}
                          </Text>
                          <Text textRole="footnote" className="font-t3-medium text-foreground tabular-nums">
                            {when}
                          </Text>
                        </View>
                        <View className="flex-row flex-wrap items-center gap-2">
                          <Text textRole="footnote" className="shrink text-foreground-muted">
                            {summary}
                          </Text>
                          {task.running ? (
                            <ScheduleStatusTag label={copy.status.running} tone="info" />
                          ) : task.lastRun?.status === "failed" || task.conditionState?.lastError ? (
                            <ScheduleStatusTag label={copy.status.failed} tone="danger" />
                          ) : task.condition ? (
                            <ScheduleStatusTag label={copy.tags.conditional} tone="neutral" />
                          ) : null}
                        </View>
                      </RowPressable>
                    </View>
                  );
                })}
            </View>
          );
        })}
      </ScrollView>
      {detail && current && (
        <TaskDetailSheet
          key={JSON.stringify(detail)}
          environmentId={detail.owner}
          task={current}
          lang={lang}
          machine={multi ? label(detail.owner) : undefined}
          timeZone={lists[detail.owner]?.timeZone}
          revisionSignal={lists[detail.owner]?.revision ?? 0}
          onClose={() => inspect(null)}
          onToggleEnabled={async (task, enabled) => {
            await scheduleApi.setEnabled(detail.owner, task.id, enabled);
            reload();
          }}
          onRunNow={async (task, run) => {
            await scheduleApi.runNow(detail.owner, task.id, run);
            reload();
          }}
          onEdit={(task) => open(detail.owner, task)}
          onDelete={async (task) => {
            await scheduleApi.remove(detail.owner, task.id);
            reload();
            return true;
          }}
          onRecover={async () => {
            const dest = availableTargets.find((m) => m.environmentId === current.movedTo?.destination);
            if (!dest) throw new Error();
            await moveSchedule(callScheduleAction, detail.owner, dest.environmentId, current, {});
            inspect(null);
            selectOnly(dest.environmentId);
            reload();
          }}
        />
      )}
      {editor && (
        <TaskEditorSheet
          environmentId={editor.target}
          owner={editor.owner}
          machines={availableTargets}
          lists={lists}
          onMachine={(target) => edit({ ...editor, target })}
          task={editor.task}
          projects={projects}
          models={models}
          home={lists[editor.target]?.home ?? null}
          lang={lang}
          onClose={() => edit(null)}
          onSaved={() => {
            edit(null);
            setSearch("");
            if (!ids.includes(editor.target)) selectOnly(editor.target);
            reload();
          }}
        />
      )}
    </SettingsScreen>
  );
}

/** Route entry for `settings/scheduled-tasks/new`: opens the create sheet on mount. */
export function SettingsRubatoScheduleNewRouteScreen() {
  return <SettingsRubatoScheduleRouteScreen initialCreate />;
}
