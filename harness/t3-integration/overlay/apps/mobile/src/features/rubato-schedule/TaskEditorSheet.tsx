import { useAtomValue } from "@effect/atom-react";
import { dualTime, moveSchedule, scheduleInZone } from "@t3tools/shared/rubatoAgenda";
import { useProjects } from "../../state/entities";
import { workLocationsAtom } from "../rubato-projects/mobileWorkLocations";
import { confirm } from "../../components/ui/Dialog";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";

import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { SettingsSection } from "../settings/components/SettingsSection";
import { callScheduleAction, scheduleApi } from "./scheduleApi";
import {
  buildTaskInputFromForm,
  buildScheduleFromForm,
  copyFor,
  emptyTaskForm,
  folderBasename,
  INTERVAL_PRESETS,
  intervalFromPreset,
  intervalPresetLabel,
  intervalPresetValue,
  scheduleModelChange,
  taskFormFromTask,
  targetPreview,
  tildePath,
  validateTaskForm,
  WEEKDAYS,
} from "./scheduleLogic";
import type {
  TaskList,
  SchedulePreview,
  ScheduledTask,
  ScheduleKind,
  ScheduleLang,
  ScheduleModelChoice,
  TaskForm,
  TaskFormErrors,
  Weekday,
} from "./scheduleTypes";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };
const KINDS: readonly ScheduleKind[] = ["daily", "weekdays", "weekly", "interval", "once"];

export interface ProjectChoice {
  readonly title: string;
  readonly workspaceRoot: string;
}

export function TaskEditorSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly owner: EnvironmentId;
  readonly machines: readonly { readonly environmentId: EnvironmentId; readonly label: string }[];
  readonly lists: Record<string, TaskList | null>;
  readonly onMachine: (id: EnvironmentId) => void;
  readonly task: ScheduledTask | null;
  readonly projects: readonly ProjectChoice[];
  readonly models: readonly ScheduleModelChoice[];
  readonly home: string | null;
  readonly lang: ScheduleLang;
  readonly onClose: () => void;
  readonly onSaved: (task: ScheduledTask) => void;
}) {
  const copy = copyFor(props.lang);
  const insets = useSafeAreaInsets();
  const [form, setForm] = useState<TaskForm>(() =>
    props.task ? taskFormFromTask(props.task) : emptyTaskForm(props.projects[0]?.workspaceRoot ?? ""),
  );
  const [errors, setErrors] = useState<TaskFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showCustomCwd, setShowCustomCwd] = useState(() => {
    if (!props.task || !props.task.cwd) return props.projects.length === 0;
    return !props.projects.some((project) => project.workspaceRoot === props.task?.cwd);
  });
  const [showModels, setShowModels] = useState(false);

  const ko = props.lang === "ko";
  const [picker, pick] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [attempt, retry] = useState(0);
  const [response, setResponse] = useState<{ key: string; value: ReturnType<typeof targetPreview> } | null>(null);
  const [conditionResult, report] = useState("");
  const [testing, setTesting] = useState(false);
  const id = props.environmentId;
  const list = props.lists[id];
  const machine = props.machines.find((m) => m.environmentId === id);
  const all = useProjects();
  const locations = useAtomValue(workLocationsAtom);
  const project = all.find((p) => p.environmentId === id && p.workspaceRoot === form.cwd);
  const link = [...locations.values()]
    .flat()
    .find((l) => l.members.some((m) => m.environmentId === id && m.projectId === project?.id));
  const targets = new Map(list?.targets?.map((t) => [t.sendTo, t.title]));
  if (props.task?.sendTo && props.owner === id)
    targets.set(props.task.sendTo, props.task.targetTitle ?? copy.fields.destination);
  const target = form.destination === "companion" ? "companion" : form.conversation;
  const again = props.task && !props.task.enabled && props.task.schedule.kind === "once" && props.task.lastRun;
  const moving = props.task && !again && id !== props.owner;
  const schedule = buildScheduleFromForm(form);
  const previewKey = JSON.stringify([id, schedule, list?.timeZone, props.lang, attempt]);
  // Hide the previous result during render, before effects run or the debounce expires.
  const preview = response?.key === previewKey ? response.value : undefined;
  useEffect(() => {
    const controller = new AbortController();
    setResponse(null);
    const timer = setTimeout(() => {
      void callScheduleAction<SchedulePreview>(id, "preview", { schedule }, { signal: controller.signal })
        .then((result) => targetPreview(result, props.lang, list?.timeZone), () => null)
        .then((value) => {
          if (!controller.signal.aborted) setResponse({ key: previewKey, value });
        });
    }, 250);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [previewKey]);
  const choice = (key: string, label: string, value: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: picker === key }}
      disabled={saving}
      onPress={() => pick(picker === key ? "" : key)}
      className="min-h-11 flex-row flex-wrap items-center justify-between gap-2 px-4 py-3"
    >
      <Text textRole="body" className="text-foreground">
        {label}
      </Text>
      <Text textRole="footnote" className="shrink text-foreground-muted">
        {value}　⌄
      </Text>
    </Pressable>
  );
  const updateForm = (patch: Partial<TaskForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    report("");
    if (submitError) setSubmitError(null);
  };

  const toggleDay = (day: Weekday) => {
    setForm((current) => {
      const exists = current.days.includes(day);
      const next = exists ? current.days.filter((d) => d !== day) : [...current.days, day];
      return { ...current, days: next };
    });
    if (errors.days) setErrors((current) => ({ ...current, days: undefined }));
  };

  const handleSubmit = async (confirmed = false) => {
    const nextErrors = validateTaskForm(form, props.lang);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    if (
      form.keepCondition &&
      form.condition &&
      (!form.condition.command.trim() ||
        !Number.isInteger(form.condition.timeoutSec) ||
        form.condition.timeoutSec < 1 ||
        form.condition.timeoutSec > 60)
    ) {
      setAdvanced(true);
      setSubmitError(
        ko ? "확인 명령어와 제한 시간(1~60초)을 확인하세요." : "Check the command and timeout (1–60 seconds).",
      );
      return;
    }
    setSaving(true);
    setSubmitError(null);
    try {
      const input = {
        ...buildTaskInputFromForm(form),
        systemPrompt: form.destination === "session" ? (props.task?.systemPrompt ?? null) : null,
      };
      if (moving && props.task) {
        const result = await moveSchedule(callScheduleAction, props.owner, id, props.task, input, !confirmed);
        if (!confirmed) {
          setSaving(false);
          confirm({
            title: ko ? `${machine?.label} 기기로 옮길까요?` : `Move to ${machine?.label}?`,
            message: `${copy.fields.nextRun} · ${dualTime(result.nextRunAt, props.lang, list?.timeZone)}\n${ko ? "이전 실행 기록은 원래 기기에 남습니다." : "History stays on the original machine."}`,
            cancelText: copy.cancel,
            confirmText: ko ? "옮기기" : "Move",
            onConfirm: () => void handleSubmit(true),
          });
          return;
        }
        props.onSaved(result);
      } else {
        props.onSaved(
          props.task && !again
            ? await scheduleApi.update(id, props.task.id, input)
            : await scheduleApi.create(id, input),
        );
      }
    } catch (error) {
      setSubmitError(copy.saveFailed);
    }
    setSaving(false);
  };

  const selectedModelLabel =
    form.model === null
      ? copy.fields.defaultModel
      : (props.models.find((entry) => entry.slug === form.model)?.name ?? form.model);

  const currentPreset = intervalPresetValue(form);

  return (
    <Sheet
      title={props.task ? copy.editTask : copy.newTask}
      onClose={props.onClose}
      dismissDisabled={saving}
      fullHeight
      confirm={{
        label: moving ? (ko ? "옮기기" : "Move") : props.task && !again ? copy.save : copy.create,
        loading: saving,
        disabled:
          !preview ||
          !machine ||
          !list ||
          !!(moving && (list.moveVersion !== 1 || props.lists[props.owner]?.moveVersion !== 1)) ||
          (form.destination !== "session" && !targets.has(target)) ||
          (form.destination === "session" && !!form.model && !props.models.some((m) => m.slug === form.model)),
        onPress: () => void handleSubmit(),
      }}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-5 px-5 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 32 }}
      >
        {list === null && <Notice tone="danger" message={copy.loadFailed} />}
        {form.destination !== "session" && !targets.has(target) && (
          <Notice
            tone="danger"
            message={ko ? "이 기기에서 대화를 다시 선택하세요." : "Choose a conversation on this machine."}
          />
        )}
        {form.destination === "session" && form.model && !props.models.some((m) => m.slug === form.model) && (
          <Notice
            tone="danger"
            message={ko ? "고급에서 이 기기의 모델을 선택하세요." : "Choose an available model in Advanced."}
          />
        )}
        {submitError ? <Notice tone="danger" message={submitError} /> : null}

        <SettingsSection title={copy.sections.basics}>
          <View className="gap-2 px-4 py-3">
            <Text textRole="footnote" className="text-foreground-muted">
              {copy.fields.name}
            </Text>
            <AppTextInput
              style={{ minHeight: 44 }}
              value={form.name}
              onChangeText={(name) => {
                updateForm({ name });
                if (errors.name) setErrors((c) => ({ ...c, name: undefined }));
              }}
              placeholder={copy.fields.namePlaceholder}
              editable={!saving}
            />
            {errors.name ? (
              <Text textRole="caption" className="text-danger-foreground">
                {errors.name}
              </Text>
            ) : null}
          </View>

          {choice(
            "target",
            ko ? "실행 대상" : "Destination",
            form.destination === "session"
              ? props.projects.find((p) => p.workspaceRoot === form.cwd)?.title ||
                  folderBasename(form.cwd) ||
                  copy.fields.project
              : (targets.get(target) ?? copy.fields.destination),
          )}
          {picker === "target" && (
            <View>
              {props.projects.map((p) => (
                <ListChoiceRow
                  key={p.workspaceRoot}
                  label={p.title}
                  description={tildePath(p.workspaceRoot, props.home)}
                  selected={form.destination === "session" && form.cwd === p.workspaceRoot}
                  onPress={() => {
                    updateForm({ destination: "session", cwd: p.workspaceRoot });
                    setShowCustomCwd(false);
                    pick("");
                  }}
                />
              ))}
              <ListChoiceRow
                label={copy.fields.manualFolder}
                selected={showCustomCwd && form.destination === "session"}
                onPress={() => {
                  updateForm({ destination: "session" });
                  setShowCustomCwd(true);
                  pick("");
                }}
              />
              {[...targets].map(([key, title]) => (
                <ListChoiceRow
                  key={key}
                  label={title}
                  selected={form.destination !== "session" && key === target}
                  onPress={() => {
                    updateForm({
                      destination: key === "companion" ? "companion" : "conversation",
                      conversation: key,
                    });
                    pick("");
                  }}
                />
              ))}
            </View>
          )}
          {form.destination === "session" && showCustomCwd && (
            <AppTextInput
              style={{ minHeight: 44 }}
              value={form.cwd}
              onChangeText={(cwd) => updateForm({ cwd })}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={copy.fields.folderPlaceholder}
              editable={!saving}
            />
          )}
          {errors.cwd && (
            <Text textRole="caption" className="px-4 text-danger-foreground">
              {errors.cwd}
            </Text>
          )}
          <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
            <Text textRole="footnote" className="text-foreground-muted">
              {form.destination === "session" ? copy.fields.prompt : copy.fields.message}
            </Text>
            <AppTextInput
              style={{ minHeight: 44 }}
              value={form.prompt}
              onChangeText={(prompt) => {
                updateForm({ prompt });
                if (errors.prompt) setErrors((c) => ({ ...c, prompt: undefined }));
              }}
              placeholder={
                form.destination === "session" ? copy.fields.promptPlaceholder : copy.fields.messagePlaceholder
              }
              multiline
              textAlignVertical="top"
              className="min-h-24"
              editable={!saving}
            />
            {errors.prompt ? (
              <Text textRole="caption" className="text-danger-foreground">
                {errors.prompt}
              </Text>
            ) : null}
          </View>
        </SettingsSection>

        <SettingsSection title={copy.sections.schedule}>
          {props.machines.length > 1 &&
            choice(
              "machine",
              ko ? "실행 환경" : "Run on",
              [
                machine?.label,
                link?.preferred.environmentId === id ? (ko ? "프로젝트 기본" : "Project default") : null,
              ]
                .filter(Boolean)
                .join(" · "),
            )}
          {picker === "machine" &&
            props.machines.map((m) => (
              <ListChoiceRow
                key={m.environmentId}
                label={m.label}
                selected={m.environmentId === id}
                description={[
                  props.lists[m.environmentId]?.timeZone,
                  m.environmentId === link?.preferred.environmentId
                    ? ko
                      ? "프로젝트 기본"
                      : "Project default"
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                disabled={saving || !props.lists[m.environmentId]}
                onPress={() => {
                  if (m.environmentId !== id) {
                    const matching = all.find(
                      (p) =>
                        p.environmentId === m.environmentId &&
                        link?.members.some(
                          (ref) => ref.environmentId === m.environmentId && ref.projectId === p.id,
                        ),
                    );
                    updateForm({
                      cwd: matching?.workspaceRoot ?? "",
                      ...scheduleInZone(
                        form,
                        preview?.nextRunAt ?? null,
                        list?.timeZone,
                        props.lists[m.environmentId]?.timeZone,
                      ),
                    });
                    setShowCustomCwd(false);
                    setResponse(null);
                    props.onMachine(m.environmentId);
                  }
                  pick("");
                }}
              />
            ))}
          {choice("repeat", ko ? "반복" : "Repeat", copy.kinds[form.kind])}
          {picker === "repeat" &&
            KINDS.map((kind, index) => (
              <ListChoiceRow
                key={kind}
                label={copy.kinds[kind]}
                selected={form.kind === kind}
                separated={index > 0}
                disabled={saving}
                onPress={() => {
                  updateForm({ kind });
                  pick("");
                  setErrors((c) => ({
                    ...c,
                    days: undefined,
                    time: undefined,
                    date: undefined,
                    window: undefined,
                  }));
                }}
              />
            ))}

          {form.kind === "weekly" ? (
            <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.fields.days}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {WEEKDAYS.map((day) => {
                  const active = form.days.includes(day);
                  return (
                    <Pressable
                      key={day}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => toggleDay(day)}
                      disabled={saving}
                      className={cn(
                        "min-h-11 min-w-11 items-center justify-center rounded-full px-3 active:opacity-70",
                        active ? "bg-primary" : "bg-subtle",
                      )}
                    >
                      <Text
                        textRole="footnote"
                        className={cn("font-t3-medium", active ? "text-primary-foreground" : "text-foreground")}
                      >
                        {copy.weekdaysShort[day]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {errors.days ? (
                <Text textRole="caption" className="text-danger-foreground">
                  {errors.days}
                </Text>
              ) : null}
            </View>
          ) : null}

          {form.kind === "once" ? (
            <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.fields.date}
              </Text>
              <AppTextInput
                style={{ minHeight: 44 }}
                value={form.date}
                onChangeText={(date) => {
                  updateForm({ date });
                  if (errors.date) setErrors((c) => ({ ...c, date: undefined }));
                }}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="numbers-and-punctuation"
                placeholder={copy.fields.datePlaceholder}
                editable={!saving}
              />
              {errors.date ? (
                <Text textRole="caption" className="text-danger-foreground">
                  {errors.date}
                </Text>
              ) : null}
            </View>
          ) : null}

          {form.kind === "interval" ? (
            <>
              <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
                <Text textRole="footnote" className="text-foreground-muted">
                  {copy.fields.every}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  {INTERVAL_PRESETS.map((preset) => {
                    const active = currentPreset === preset.value;
                    return (
                      <Pressable
                        key={preset.value}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        disabled={saving}
                        onPress={() => {
                          const next = intervalFromPreset(preset.value);
                          if (next) updateForm(next);
                        }}
                        className={cn(
                          "min-h-11 min-w-11 items-center justify-center rounded-full px-3 active:opacity-70",
                          active ? "bg-primary" : "bg-subtle",
                        )}
                      >
                        <Text
                          textRole="footnote"
                          className={cn(
                            "font-t3-medium tabular-nums",
                            active ? "text-primary-foreground" : "text-foreground",
                          )}
                        >
                          {intervalPresetLabel(preset, props.lang)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <View className="border-border-subtle" style={HAIRLINE_TOP}>
                <ListToggleRow
                  label={copy.fields.window}
                  value={form.windowOn}
                  disabled={saving}
                  onValueChange={(windowOn) => updateForm({ windowOn })}
                />
              </View>
              {form.windowOn ? (
                <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
                  <View className="flex-row gap-3">
                    <View className="flex-1 gap-1">
                      <Text textRole="caption" className="text-foreground-muted">
                        {copy.fields.windowStart}
                      </Text>
                      <AppTextInput
                        style={{ minHeight: 44 }}
                        value={form.windowStart}
                        onChangeText={(windowStart) => {
                          updateForm({ windowStart });
                          if (errors.window) setErrors((c) => ({ ...c, window: undefined }));
                        }}
                        keyboardType="numbers-and-punctuation"
                        placeholder="09:00"
                        editable={!saving}
                      />
                    </View>
                    <View className="flex-1 gap-1">
                      <Text textRole="caption" className="text-foreground-muted">
                        {copy.fields.windowEnd}
                      </Text>
                      <AppTextInput
                        style={{ minHeight: 44 }}
                        value={form.windowEnd}
                        onChangeText={(windowEnd) => {
                          updateForm({ windowEnd });
                          if (errors.window) setErrors((c) => ({ ...c, window: undefined }));
                        }}
                        keyboardType="numbers-and-punctuation"
                        placeholder="18:00"
                        editable={!saving}
                      />
                    </View>
                  </View>
                  {errors.window ? (
                    <Text textRole="caption" className="text-danger-foreground">
                      {errors.window}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </>
          ) : (
            <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.fields.time}{" "}
                {list?.timeZone && list.timeZone !== Intl.DateTimeFormat().resolvedOptions().timeZone
                  ? `· ${list.timeZone}`
                  : ""}
              </Text>
              <AppTextInput
                style={{ minHeight: 44 }}
                value={form.time}
                onChangeText={(time) => {
                  updateForm({ time });
                  if (errors.time) setErrors((c) => ({ ...c, time: undefined }));
                }}
                keyboardType="numbers-and-punctuation"
                placeholder={copy.fields.timePlaceholder}
                editable={!saving}
              />
              {errors.time ? (
                <Text textRole="caption" className="text-danger-foreground">
                  {errors.time}
                </Text>
              ) : null}
            </View>
          )}
          <View className="gap-1 px-4 py-3">
            <Text textRole="footnote" className="text-foreground-muted">
              {copy.fields.nextRun} · {machine?.label ?? (ko ? "실행 기기" : "Target device")}
            </Text>
            {preview === null ? (
              <>
                <Text accessibilityRole="alert" textRole="footnote" className="text-danger-foreground">
                  {ko ? "다음 실행 시각을 확인할 수 없습니다. 일정과 기기 연결을 확인하세요." : "Can’t confirm the next run. Check the schedule and connection."}
                </Text>
                <Pressable accessibilityRole="button" className="min-h-11 justify-center" onPress={() => retry(attempt + 1)}>
                  <Text textRole="body" className="text-primary-text">{ko ? "다시 시도하기" : "Try again"}</Text>
                </Pressable>
              </>
            ) : (
              <Text textRole="body" className="tabular-nums">{preview?.label ?? (ko ? "확인 중…" : "Checking…")}</Text>
            )}
          </View>
        </SettingsSection>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: advanced }}
          className="min-h-11 flex-row flex-wrap items-center justify-between gap-2"
          onPress={() => setAdvanced(!advanced)}
        >
          <Text textRole="body" className="font-t3-medium text-foreground">
            {advanced ? "⌄" : "›"}　{ko ? "고급" : "Advanced"}
          </Text>
          <Text textRole="footnote" className="shrink text-foreground-muted">
            {[
              form.destination === "session" ? selectedModelLabel : null,
              form.keepCondition ? copy.tags.conditional : copy.sections.condition,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </Pressable>
        {advanced && form.destination === "session" ? (
          <SettingsSection title={copy.sections.model}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowModels((open) => !open)}
              className="min-h-11 flex-row flex-wrap items-center justify-between px-4 py-3.5 active:opacity-70"
            >
              <Text textRole="body" className="text-foreground">
                {copy.fields.model}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                {selectedModelLabel}
              </Text>
            </Pressable>
            {showModels ? (
              <View className="border-border-subtle" style={HAIRLINE_TOP}>
                <ListChoiceRow
                  label={copy.fields.defaultModel}
                  selected={form.model === null}
                  disabled={saving}
                  onPress={() => {
                    updateForm(scheduleModelChange(form, null));
                    setShowModels(false);
                  }}
                />
                {props.models.map((model) => (
                  <ListChoiceRow
                    key={model.slug}
                    label={model.name}
                    description={model.providerLabel}
                    selected={form.model === model.slug}
                    separated
                    disabled={saving}
                    onPress={() => {
                      updateForm(scheduleModelChange(form, model));
                      setShowModels(false);
                    }}
                  />
                ))}
              </View>
            ) : null}
          </SettingsSection>
        ) : null}

        {advanced && (
          <SettingsSection title={copy.sections.condition}>
            <ListToggleRow
              label={copy.sections.condition}
              value={form.keepCondition}
              disabled={saving}
              onValueChange={(keepCondition) =>
                updateForm({
                  keepCondition,
                  condition: form.condition ?? {
                    command: "",
                    summary: null,
                    mode: "on_change",
                    timeoutSec: 15,
                    passOutput: true,
                  },
                })
              }
            />
            {form.keepCondition && form.condition && (
              <View className="gap-3 px-4 py-3">
                <AppTextInput
                  style={{ minHeight: 44 }}
                  placeholder={ko ? "조건 요약" : "Summary"}
                  value={form.condition.summary ?? ""}
                  onChangeText={(summary) => updateForm({ condition: { ...form.condition!, summary } })}
                />
                <AppTextInput
                  style={{ minHeight: 44 }}
                  placeholder={ko ? "확인 명령어" : "Check command"}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={form.condition.command}
                  onChangeText={(command) => updateForm({ condition: { ...form.condition!, command } })}
                />
                <ListToggleRow
                  label={ko ? "결과가 바뀔 때만 실행" : "Only when output changes"}
                  value={form.condition.mode === "on_change"}
                  onValueChange={(changed) =>
                    updateForm({ condition: { ...form.condition!, mode: changed ? "on_change" : "every_match" } })
                  }
                />
                <ListToggleRow
                  label={ko ? "결과를 요청에 포함" : "Include output"}
                  value={form.condition.passOutput}
                  onValueChange={(passOutput) => updateForm({ condition: { ...form.condition!, passOutput } })}
                />
                <Text textRole="footnote" className="text-foreground-muted">
                  {ko ? "제한 시간 (초)" : "Timeout (seconds)"}
                </Text>
                <AppTextInput
                  style={{ minHeight: 44 }}
                  keyboardType="number-pad"
                  value={String(form.condition.timeoutSec || "")}
                  onChangeText={(text) =>
                    updateForm({ condition: { ...form.condition!, timeoutSec: Number(text) } })
                  }
                />
                <Button
                  tone="secondary"
                  label={ko ? "조건 시험하기" : "Test condition"}
                  loading={testing}
                  disabled={!form.condition.command.trim() || saving}
                  onPress={() => {
                    setTesting(true);
                    void callScheduleAction<{ matched: boolean; error?: string }>(
                      id,
                      "test-condition",
                      { condition: form.condition, cwd: form.destination === "session" ? form.cwd : null },
                      { timeoutMs: 75000 },
                    )
                      .then(
                        (r) =>
                          report(
                            r.error
                              ? copy.status.failed
                              : r.matched
                                ? ko
                                  ? "조건 충족"
                                  : "Matched"
                                : ko
                                  ? "조건 미충족"
                                  : "Not matched",
                          ),
                        () => report(copy.status.failed),
                      )
                      .finally(() => setTesting(false));
                  }}
                />
                {conditionResult && (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {conditionResult}
                  </Text>
                )}
              </View>
            )}
          </SettingsSection>
        )}
      </ScrollView>
    </Sheet>
  );
}
