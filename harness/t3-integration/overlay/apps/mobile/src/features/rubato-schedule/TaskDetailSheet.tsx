import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { confirm } from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { SettingsSection } from "../settings/components/SettingsSection";
import { scheduleApi } from "./scheduleApi";
import {
  copyFor,
  folderBasename,
  formatDuration,
  formatRelativeTime,
  formatRunTimestamp,
  reasonLabel,
  runStatusTone,
  targetLabel,
  tildePath,
} from "./scheduleLogic";
import { ScheduleStatusTag } from "./ScheduleStatusTag";
import type { ScheduledTask, ScheduleLang, ScheduleRun } from "./scheduleTypes";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };

export function TaskDetailSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly home: string | null;
  readonly lang: ScheduleLang;
  readonly modelName: string;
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
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadRuns = useCallback(async () => {
    try {
      const response = await scheduleApi.runs(props.environmentId, task.id);
      setRuns(response.runs);
      setRunsError(null);
      setNowMs(Date.now());
    } catch (error) {
      setRunsError(error instanceof Error ? error.message : copy.historyFailed);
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
      setActionError(error instanceof Error ? error.message : copy.toggleFailed);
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
      setActionError(error instanceof Error ? error.message : copy.runFailed);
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
            setActionError(error instanceof Error ? error.message : copy.deleteFailed);
          }
          setDeleting(false);
        })();
      },
    });
  };

  const destinationText = task.sendTo
    ? targetLabel(task.sendTo, props.lang)
    : tildePath(task.cwd, props.home) || folderBasename(task.cwd);

  const nextRunText =
    task.enabled && task.nextRunAt
      ? `${task.nextRunLabel ?? formatRunTimestamp(task.nextRunAt, props.lang)} · ${formatRelativeTime(task.nextRunAt, nowMs, props.lang)}`
      : copy.fields.noNextRun;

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

        <SettingsSection title={copy.sections.details}>
          <ListRowLayout label={copy.fields.scheduleSummary} detail={task.summary} />
          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <View className="min-h-14 flex-row items-center justify-between gap-3 px-4 py-3">
              <Text textRole="body" className="text-foreground">
                {copy.fields.nextRun}
              </Text>
              <Text textRole="footnote" className="shrink text-right text-foreground-muted tabular-nums">
                {nextRunText}
              </Text>
            </View>
          </View>
          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <ListRowLayout
              label={task.sendTo ? copy.fields.destination : copy.fields.project}
              description={destinationText}
            />
          </View>
          {task.sendTo === null ? (
            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <ListRowLayout label={copy.fields.model} detail={props.modelName} />
            </View>
          ) : null}
          {task.condition ? (
            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <ListRowLayout
                label={copy.sections.condition}
                description={task.condition.summary ?? task.condition.command}
              />
            </View>
          ) : null}
          {task.prompt ? (
            <View className="border-border-subtle px-4 py-3 gap-1" style={HAIRLINE_TOP}>
              <Text textRole="footnote" className="text-foreground-muted">
                {task.sendTo ? copy.fields.message : copy.fields.prompt}
              </Text>
              <Text textRole="body" selectable className="text-foreground">
                {task.prompt}
              </Text>
            </View>
          ) : null}
        </SettingsSection>

        <SettingsSection title={copy.sections.actions}>
          <ListToggleRow
            label={copy.fields.enabled}
            value={task.enabled}
            disabled={toggling || deleting}
            onValueChange={(next) => void handleToggle(next)}
          />
          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <ListActionRow
              icon="play"
              label={copy.runNow}
              loading={runningNow}
              disabled={busy}
              onPress={() => void handleRunNow()}
            />
          </View>
          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <ListActionRow
              icon="pencil"
              label={copy.edit}
              disabled={busy}
              onPress={() => props.onEdit(task)}
            />
          </View>
          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <ListActionRow
              icon="trash"
              label={deleting ? copy.deleting : copy.delete}
              tone="danger"
              loading={deleting}
              disabled={busy}
              onPress={handleDelete}
            />
          </View>
        </SettingsSection>

        <SettingsSection title={copy.sections.history}>
          {runsError ? (
            <View className="gap-2 px-4 py-3">
              <Text textRole="footnote" className="text-danger-foreground">
                {runsError}
              </Text>
              <Button size="compact" label={copy.retry} onPress={() => void loadRuns()} />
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
            runs.slice(0, 20).map((run, index) => {
              const timestamp = formatRunTimestamp(run.startedAt ?? run.scheduledFor, props.lang);
              const duration = formatDuration(run.startedAt, run.finishedAt, props.lang);
              const reason = reasonLabel(run.reason, props.lang);
              return (
                <View
                  key={run.id}
                  className="border-border-subtle gap-2 px-4 py-3"
                  style={index > 0 ? HAIRLINE_TOP : undefined}
                >
                  <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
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
                  </View>
                  {reason || run.detail ? (
                    <Text textRole="footnote" selectable className="text-foreground-muted">
                      {[reason, run.detail].filter(Boolean).join(" — ")}
                    </Text>
                  ) : null}
                  {run.skipCount > 1 ? (
                    <Text textRole="caption" className="text-foreground-muted tabular-nums">
                      {props.lang === "ko" ? `${run.skipCount}회 건너뜀` : `${run.skipCount} skipped`}
                    </Text>
                  ) : null}
                  {run.status === "failed" ? (
                    <View className="pt-0.5">
                      <Button
                        size="compact"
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
        </SettingsSection>
      </ScrollView>
    </Sheet>
  );
}
