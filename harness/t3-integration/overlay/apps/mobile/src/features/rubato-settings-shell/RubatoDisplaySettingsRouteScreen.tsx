// Consolidated Appearance & Alerts › Display screen:
// Theme + Language (moved from General) + Android navigation + Text / Terminal / Code / Tool calls.
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { AndroidNavigationAppearanceSection } from "../settings/appearance/sections/AndroidNavigationAppearanceSection";
import { CodeAppearanceSection } from "../settings/appearance/sections/CodeAppearanceSection";
import { TerminalAppearanceSection } from "../settings/appearance/sections/TerminalAppearanceSection";
import { TextAppearanceSection } from "../settings/appearance/sections/TextAppearanceSection";
import { ThemeAppearanceSection } from "../settings/appearance/sections/ThemeAppearanceSection";
import { ToolCallsAppearanceSection } from "../settings/appearance/sections/ToolCallsAppearanceSection";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { LanguageSettingsSection } from "../settings/SettingsLanguageRouteScreen";
import { useRubatoSettingsCopy } from "./rubatoSettingsCopy";

export function RubatoDisplaySettingsRouteScreen() {
  const t = useRubatoSettingsCopy();
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={t("Display")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <ThemeAppearanceSection />
        <LanguageSettingsSection />
        {Platform.OS === "android" ? <AndroidNavigationAppearanceSection /> : null}
        <TextAppearanceSection />
        <TerminalAppearanceSection />
        <CodeAppearanceSection />
        <ToolCallsAppearanceSection />
      </ScrollView>
    </SettingsScreen>
  );
}
