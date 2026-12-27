import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { SettingsSection } from "../settings/components/SettingsSection";
import { scheduleApi } from "./scheduleApi";
import {
  buildTaskInputFromForm,
  copyFor,
  emptyTaskForm,
  folderBasename,
  INTERVAL_PRESETS,
  intervalFromPreset,
  intervalPresetLabel,
  intervalPresetValue,
  scheduleModelChange,
  taskFormFromTask,
  tildePath,
  validateTaskForm,
  WEEKDAYS,
} from "./scheduleLogic";
import type {
  Destination,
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

function persistTask(
  environmentId: EnvironmentId,
  existing: ScheduledTask | null,
  form: TaskForm,
): Promise<ScheduledTask> {
  const input = buildTaskInputFromForm(form);
  return existing
    ? scheduleApi.update(environmentId, existing.id, input)
    : scheduleApi.create(environmentId, input);
}

export function TaskEditorSheet(props: {
  readonly environmentId: EnvironmentId;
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

  const destinationOptions = useMemo(
    () =>
      (["session", "companion", "conversation"] as const).map((value: Destination) => ({
        value,
        label: copy.destinations[value],
      })),
    [copy.destinations],
  );

  const updateForm = (patch: Partial<TaskForm>) => {
    setForm((current) => ({ ...current, ...patch }));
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

  const handleSubmit = async () => {
    const nextErrors = validateTaskForm(form, props.lang);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const saved = await persistTask(props.environmentId, props.task, form);
      props.onSaved(saved);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : copy.saveFailed);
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
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-5 px-5 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 32 }}
      >
        {submitError ? <Notice tone="danger" message={submitError} /> : null}

        <SettingsSection title={copy.sections.basics}>
          <View className="gap-2 px-4 py-3">
            <Text textRole="footnote" className="text-foreground-muted">
              {copy.fields.name}
            </Text>
            <AppTextInput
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

          <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
            <Text textRole="footnote" className="text-foreground-muted">
              {copy.fields.destination}
            </Text>
            <SegmentedControl
              options={destinationOptions}
              selected={form.destination}
              onSelect={(destination) => {
                updateForm({ destination });
                setErrors((c) => ({ ...c, cwd: undefined, conversation: undefined, prompt: undefined }));
              }}
            />
          </View>

          {form.destination === "session" ? (
            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <View className="px-4 pt-3 pb-1">
                <Text textRole="footnote" className="text-foreground-muted">
                  {copy.fields.project}
                </Text>
              </View>
              {props.projects.map((project, index) => (
                <ListChoiceRow
                  key={project.workspaceRoot}
                  label={project.title || folderBasename(project.workspaceRoot)}
                  description={tildePath(project.workspaceRoot, props.home)}
                  selected={!showCustomCwd && form.cwd === project.workspaceRoot}
                  separated={index > 0}
                  disabled={saving}
                  onPress={() => {
                    setShowCustomCwd(false);
                    updateForm({ cwd: project.workspaceRoot });
                    if (errors.cwd) setErrors((c) => ({ ...c, cwd: undefined }));
                  }}
                />
              ))}
              <View className="border-border-subtle gap-2 px-4 py-3" style={props.projects.length > 0 ? HAIRLINE_TOP : undefined}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowCustomCwd((open) => !open)}
                  className="self-start active:opacity-70"
                >
                  <Text textRole="footnote" className="font-t3-medium text-primary-text">
                    {copy.fields.manualFolder}
                  </Text>
                </Pressable>
                {showCustomCwd ? (
                  <AppTextInput
                    value={form.cwd}
                    onChangeText={(cwd) => {
                      updateForm({ cwd });
                      if (errors.cwd) setErrors((c) => ({ ...c, cwd: undefined }));
                    }}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={copy.fields.folderPlaceholder}
                    editable={!saving}
                  />
                ) : null}
                {errors.cwd ? (
                  <Text textRole="caption" className="text-danger-foreground">
                    {errors.cwd}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}

          {form.destination === "conversation" ? (
            <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.fields.conversation}
              </Text>
              <AppTextInput
                value={form.conversation}
                onChangeText={(conversation) => {
                  updateForm({ conversation });
                  if (errors.conversation) setErrors((c) => ({ ...c, conversation: undefined }));
                }}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={copy.fields.conversationPlaceholder}
                editable={!saving}
              />
              {errors.conversation ? (
                <Text textRole="caption" className="text-danger-foreground">
                  {errors.conversation}
                </Text>
              ) : null}
            </View>
          ) : null}

          <View className="border-border-subtle gap-2 px-4 py-3" style={HAIRLINE_TOP}>
            <Text textRole="footnote" className="text-foreground-muted">
              {form.destination === "session" ? copy.fields.prompt : copy.fields.message}
            </Text>
            <AppTextInput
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
          {KINDS.map((kind, index) => (
            <ListChoiceRow
              key={kind}
              label={copy.kinds[kind]}
              selected={form.kind === kind}
              separated={index > 0}
              disabled={saving}
              onPress={() => {
                updateForm({ kind });
                setErrors((c) => ({ ...c, days: undefined, time: undefined, date: undefined, window: undefined }));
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
                        "min-h-9 min-w-10 items-center justify-center rounded-full px-3 active:opacity-70",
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
                          "min-h-9 items-center justify-center rounded-full px-3 active:opacity-70",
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
                {copy.fields.time}
              </Text>
              <AppTextInput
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
        </SettingsSection>

        {form.destination === "session" ? (
          <SettingsSection title={copy.sections.model}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowModels((open) => !open)}
              className="flex-row items-center justify-between px-4 py-3.5 active:opacity-70"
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

        {form.condition ? (
          <SettingsSection title={copy.sections.condition} footer={copy.fields.conditionHint}>
            <ListToggleRow
              label={copy.fields.keepCondition}
              description={form.condition.summary ?? form.condition.command}
              value={form.keepCondition}
              disabled={saving}
              onValueChange={(keepCondition) => updateForm({ keepCondition })}
            />
          </SettingsSection>
        ) : null}

        <View className="gap-2 pt-1">
          <Button
            tone="primary"
            fullWidth
            label={props.task ? copy.save : copy.create}
            loading={saving}
            onPress={() => void handleSubmit()}
          />
          <Button
            tone="text"
            fullWidth
            label={copy.cancel}
            disabled={saving}
            onPress={props.onClose}
          />
        </View>
      </ScrollView>
    </Sheet>
  );
}
