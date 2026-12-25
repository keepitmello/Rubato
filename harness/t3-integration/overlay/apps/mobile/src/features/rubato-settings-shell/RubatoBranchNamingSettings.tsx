// Worktree branch prefix settings for Dev & System › Git & Worktrees.
// Removes unsupported T3 AI text-generation branch modes/instructions (`semantic` / `custom` /
// `branchNameInstructions`) while preserving static branch prefix configuration.
import type { BranchNamingMode, ServerSettingsPatch } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SettingsSection } from "../settings/components/SettingsSection";

export function RubatoBranchNamingSettings(props: {
  readonly mode: BranchNamingMode | null;
  readonly prefix: string | null;
  readonly disabled: boolean;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  // Save on exit too: Android Back hides the keyboard without ending editing.
  const draftRef = useRef<{ text: string; over: string | null } | null>(null);

  const edit = (text: string) => {
    draftRef.current = { text, over: props.prefix };
  };

  const take = (): ServerSettingsPatch => {
    const draft = draftRef.current;
    draftRef.current = null;
    if (draft === null || draft.over !== props.prefix) return {};
    const value = draft.text.trim();
    if (props.prefix !== null && value === props.prefix && props.mode === "static") return {};
    return props.mode === "static"
      ? { branchNamePrefix: value }
      : { branchNamingMode: "static", branchNamePrefix: value };
  };

  const send = (patch: ServerSettingsPatch) => {
    if (Object.keys(patch).length > 0) props.onChange(patch);
  };

  const saveDrafts = useEffectEvent(() => send(take()));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves unsent branch prefix draft to server settings when the section unmounts
  useEffect(() => () => saveDrafts(), []);

  return (
    <SettingsSection
      title={gt`Worktree branch naming`}
      trailing={
        props.prefix === null ? (
          <Text className="text-xs text-foreground-muted">
            <T>Mixed</T>
          </Text>
        ) : null
      }
    >
      <View className="gap-2 px-4 py-3">
        <Text className="text-sm text-foreground-muted">
          {gt`Use ${{ short: "rubato" }} or ${{ slash: "rubato/" }} for ${{ example: "rubato/add-search" }}. Leave empty for no prefix.`}
        </Text>
        <AppTextInput
          key={props.prefix}
          accessibilityLabel={gt`Branch prefix`}
          onChangeText={edit}
          defaultValue={props.prefix ?? ""}
          placeholder={props.prefix === null ? gt`Mixed` : gt`No prefix`}
          editable={!props.disabled}
          autoCapitalize="none"
          autoCorrect={false}
          className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
          onEndEditing={() => send(take())}
        />
      </View>
    </SettingsSection>
  );
}
