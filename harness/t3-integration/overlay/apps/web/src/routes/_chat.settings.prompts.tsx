import { createFileRoute } from "@tanstack/react-router";

import { RubatoPromptsSettingsPanel } from "../components/settings/RubatoPromptsSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

// Settings › Prompts (prompts-edits.mjs).
function SettingsPromptsRoute() {
  return (
    <SettingsPageContainer width="wide">
      <RubatoPromptsSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/prompts")({
  component: SettingsPromptsRoute,
});
