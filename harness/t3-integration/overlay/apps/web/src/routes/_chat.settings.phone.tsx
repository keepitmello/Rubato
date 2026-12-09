import { createFileRoute } from "@tanstack/react-router";

import { RubatoPhoneConnectWizard } from "../components/settings/RubatoPhoneConnectWizard";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function RubatoPhoneRoutePage() {
  return (
    <SettingsPageContainer>
      <RubatoPhoneConnectWizard />
    </SettingsPageContainer>
  );
}

// Settings › Phone (phone-edits.mjs). Deep-link alias for the guided Android/Tailscale setup.
export const Route = createFileRoute("/_chat/settings/phone")({
  component: RubatoPhoneRoutePage,
});
