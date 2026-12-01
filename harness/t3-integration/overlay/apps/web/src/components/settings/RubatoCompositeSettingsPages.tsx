// Composite settings pages that reorganize upstream T3 panels and Rubato sections
// into a 4-group cognitive layout without splitting upstream panel source files.
import { useNavigate } from "@tanstack/react-router";

import { isSecretsFeatureEnabled } from "../../env";
import { Button } from "../ui/button";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { ArchivedThreadsPanel } from "./ArchivedThreadsPanel";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { BrowserSettingsPanel, DevicesSettingsPanel } from "./IntegrationsSettings";
import { LabsSettingsPanel } from "./LabsSettingsPanel";
import { RubatoAboutSection } from "./RubatoAboutSection";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";
import { RubatoPhoneSettingsPanel } from "./RubatoPhoneSettings";
import { RubatoSectionScope } from "./rubatoSectionFilter";
import { SecretsSettingsPanel } from "./SecretsSettings";
import {
  AboutSettingsPanel,
  ChatSettingsPanel,
  DiffsSettingsPanel,
  GeneralSettingsPanel,
  MaintenanceSettingsPanel,
  ThreadsSettingsPanel,
} from "./SettingsPanels";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { SnapShotSettings } from "./SnapShotSettings";
import { SourceControlSettingsPanel } from "./SourceControlSettings";
import { WorktreesSettingsPanel } from "./WorktreesSettings";

/** AI › Chat & Threads */
export function RubatoChatAndThreadsPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <ChatSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <ThreadsSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Tools & Permissions › Browser (Rubato browser_agent backend + T3 preview browser) */
export function RubatoBrowserPage() {
  return (
    <SettingsPageContainer>
      <RubatoBrowserAgentSettingsSection showModelControls={false} />
      <RubatoSectionScope>
        <BrowserSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Tools & Permissions › Connections & Devices */
export function RubatoConnectionsAndDevicesPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <RubatoPhoneSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <ConnectionsSettings view="environments" />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <ConnectionsSettings view="access" />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <DevicesSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/**
 * Appearance & Alerts › Display & Sidebar.
 * Uses an exclude filter on GeneralSettingsPanel so any new upstream General section
 * added in future T3 pins automatically surfaces here instead of vanishing.
 */
export function RubatoDisplayAndSidebarPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <AppearanceSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope exclude={["rubato-about", "notifications", "confirmations"]}>
        <GeneralSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Appearance & Alerts › Notifications & Confirmations */
export function RubatoNotificationsPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope only={["notifications", "confirmations"]}>
        <GeneralSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Dev & System › Git & Worktrees */
export function RubatoGitAndWorktreesPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <SourceControlSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <DiffsSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <WorktreesSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Dev & System › Advanced */
export function RubatoAdvancedSettingsPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <MaintenanceSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <LabsSettingsPanel />
      </RubatoSectionScope>
      {isSecretsFeatureEnabled ? (
        <RubatoSectionScope>
          <SecretsSettingsPanel />
        </RubatoSectionScope>
      ) : null}
      <RubatoSectionScope>
        <SnapShotSettings />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <ArchivedThreadsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Dev & System › About */
export function RubatoAboutPage() {
  const navigate = useNavigate();
  return (
    <SettingsPageContainer>
      <SettingsSection id="rubato-about" title="About">
        <RubatoAboutSection />
      </SettingsSection>
      <SettingsSection id="rubato-stats-link" title="Usage stats">
        <SettingsRow
          title="Usage statistics"
          description="Open token usage, session activity, and cost breakdowns."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/stats" })}>
              Open stats
            </Button>
          }
        />
      </SettingsSection>
      <RubatoSectionScope>
        <AboutSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}
