import { dualTime } from "@t3tools/shared/rubatoAgenda";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { confirm } from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { scheduleApi } from "./scheduleApi";
import {
  copyFor,
  folderBasename,
  formatDuration,
  formatScheduleSummary,
  formatRunTimestamp,
  reasonLabel,
  runStatusTone,
  targetLabel,
} from "./scheduleLogic";
import { ScheduleStatusTag } from "./ScheduleStatusTag";
import type { ScheduledTask, ScheduleLang, ScheduleRun } from "./scheduleTypes";

export function TaskDetailSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly machine: string | undefined;
  readonly timeZone: string | undefined;
  readonly onRecover: () => Promise<void>;
  readonly lang: ScheduleLang;

  readonly revisionSignal: number;
  readonly onClose: () => void;
  readonly onToggleEnabled: (task: ScheduledTask, enabled: boolean) => Promise<void>;
  readonly onRunNow: (task: ScheduledTask, fromRunId?: string) => Promise<void>;
  readonly onEdit: (task: ScheduledTask) => void;
  readonly onDelete: (task: ScheduledTask) => Promise<boolean>;
}) {
  const copy = copyFor(props.lang);
  const insets = useSafeAreaInsets();
  const { task } = props;
  const [runs, setRuns] = useState<readonly ScheduleRun[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [runningNow, setRunningNow] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expanded, expand] = useState<string | null>(null);

  const latestRunsRequest = useRef(0);
  const loadRuns = useCallback(async () => {
    const request = ++latestRunsRequest.current;
    try {
      const response = await scheduleApi.runs(props.environmentId, task.id);
      if (request !== latestRunsRequest.current) return;
      setRuns(response.runs);
      setRunsError(null);
    } catch {
      if (request === latestRunsRequest.current) setRunsError(copy.historyFailed);
    }
  }, [props.environmentId, task.id, copy.historyFailed]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns, props.revisionSignal]);

  const handleToggle = async (next: boolean) => {
    setToggling(true);
    setActionError(null);
    try {
      await props.onToggleEnabled(task, next);
    } catch (error) {
      setActionError(copy.toggleFailed);
    }
    setToggling(false);
  };

  const handleRunNow = async (fromRunId?: string) => {
    setRunningNow(true);
    setActionError(null);
    try {
      await props.onRunNow(task, fromRunId);
      await loadRuns();
    } catch (error) {
      setActionError(copy.runFailed);
    }
    setRunningNow(false);
  };

  const handleDelete = () => {
    confirm({
      title: copy.deleteConfirmTitle(task.name),
      message: copy.deleteConfirmBody,
      cancelText: copy.cancel,
      confirmText: copy.delete,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setDeleting(true);
          setActionError(null);
          try {
            const ok = await props.onDelete(task);
            if (ok) props.onClose();
          } catch (error) {
            setActionError(copy.deleteFailed);
          }
          setDeleting(false);
        })();
      },
    });
  };

  const destinationText = task.sendTo
    ? task.targetTitle || targetLabel(task.sendTo, props.lang)
    : folderBasename(task.cwd);

  const nextRunText =
    task.enabled && task.nextRunAt ? dualTime(task.nextRunAt, props.lang, props.timeZone) : copy.fields.noNextRun;

  const busy = deleting || runningNow;

  return (
    <Sheet title={task.name} onClose={props.onClose} dismissDisabled={deleting}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-5 px-5 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 20 }}
      >
        {actionError ? <Notice tone="danger" message={actionError} /> : null}

        <View className="gap-2">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {[destinationText, props.machine].filter(Boolean).join(" · ")}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted tabular-nums">
            {formatScheduleSummary(task.schedule, props.lang)} {props.timeZone}
          </Text>
          <Text textRole="body" className="text-foreground tabular-nums">
            {copy.fields.nextRun}　{nextRunText}
          </Text>
        </View>
        {task.movedTo ? (
          <Button
            tone="secondary"
            label={props.lang === "ko" ? "옮긴 작업 확인하기" : "Check moved task"}
            onPress={() => void props.onRecover().catch(() => setActionError(copy.loadFailed))}
          />
        ) : (
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={
                !task.enabled && task.schedule.kind === "once" && task.lastRun
                  ? props.lang === "ko"
                    ? "다시 예약하기"
                    : "Schedule again"
                  : copy.edit
              }
              disabled={busy}
              onPress={() => props.onEdit(task)}
            />
            <Button
              tone="secondary"
              label={copy.runNow}
              loading={runningNow}
              disabled={busy || task.running}
              onPress={() => void handleRunNow()}
            />
            {!(!task.enabled && task.schedule.kind === "once" && task.lastRun) && (
              <Button
                tone="secondary"
                label={
                  task.enabled
                    ? props.lang === "ko"
                      ? "일시 정지하기"
                      : "Pause"
                    : props.lang === "ko"
                      ? "재개하기"
                      : "Resume"
                }
                disabled={toggling || busy}
                onPress={() => void handleToggle(!task.enabled)}
              />
            )}
          </View>
        )}
        <Text textRole="body" selectable className="text-foreground">
          {task.prompt}
        </Text>
        {task.condition && (
          <Text textRole="footnote" className="text-foreground-muted">
            {copy.sections.condition} · {task.condition.summary ?? copy.tags.conditional}
          </Text>
        )}
        <View className="gap-2">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {copy.sections.history}
          </Text>
          {runsError ? (
            <View className="gap-2 px-4 py-3">
              <Text textRole="footnote" className="text-danger-foreground">
                {runsError}
              </Text>
              <Button label={copy.retry} onPress={() => void loadRuns()} />
            </View>
          ) : runs === null ? (
            <View className="flex-row items-center gap-2 px-4 py-4">
              <AppActivityIndicator />
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.historyLoading}
              </Text>
            </View>
          ) : runs.length === 0 ? (
            <View className="px-4 py-4">
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.historyEmpty}
              </Text>
            </View>
          ) : (
            runs.map((run) => {
              const timestamp = formatRunTimestamp(run.startedAt ?? run.scheduledFor, props.lang);
              const duration = formatDuration(run.startedAt, run.finishedAt, props.lang);
              const reason = reasonLabel(run.reason, props.lang);
              return (
                <View key={run.id} className="gap-2 py-1">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: expanded === run.id }}
                    onPress={() => expand(expanded === run.id ? null : run.id)}
                    className="min-h-11 flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1"
                  >
                    <View className="min-w-0 shrink flex-row flex-wrap items-center gap-2">
                      <ScheduleStatusTag label={copy.status[run.status]} tone={runStatusTone(run)} />
                      {run.trigger === "manual" ? (
                        <Text textRole="caption" className="text-foreground-muted">
                          {copy.tags.manual}
                        </Text>
                      ) : null}
                    </View>
                    <Text textRole="caption" className="shrink text-foreground-muted tabular-nums">
                      {duration ? `${timestamp} · ${duration}` : timestamp}
                    </Text>
                  </Pressable>
                  {expanded === run.id && reason ? (
                    <Text textRole="footnote" selectable className="text-foreground-muted">
                      {reason}
                    </Text>
                  ) : null}
                  {run.skipCount > 1 ? (
                    <Text textRole="caption" className="text-foreground-muted tabular-nums">
                      {props.lang === "ko" ? `${run.skipCount}회 건너뜀` : `${run.skipCount} skipped`}
                    </Text>
                  ) : null}
                  {!task.movedTo && run.status === "failed" ? (
                    <View className="pt-0.5">
                      <Button
                        tone="secondary"
                        label={copy.retry}
                        disabled={busy}
                        onPress={() => void handleRunNow(run.id)}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
        <ListActionRow
          icon="trash"
          label={deleting ? copy.deleting : copy.delete}
          tone="danger"
          loading={deleting}
          disabled={busy}
          onPress={handleDelete}
        />
      </ScrollView>
    </Sheet>
  );
}
