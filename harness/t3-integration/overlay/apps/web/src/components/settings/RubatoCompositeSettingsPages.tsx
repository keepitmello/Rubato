// Composite settings pages that reorganize upstream T3 panels and Rubato sections
// into a 4-group cognitive layout without splitting upstream panel source files.
import { useNavigate } from "@tanstack/react-router";

import { setRubatoOnboardingDismissed, useRubatoOnboardingDismissed } from "../../state/rubatoOnboarding";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { ArchivedThreadsPanel } from "./ArchivedThreadsPanel";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { BrowserSettingsPanel, DevicesSettingsPanel } from "./IntegrationsSettings";
import { LabsSettingsPanel } from "./LabsSettingsPanel";
import { RubatoAboutSection } from "./RubatoAboutSection";
import { RubatoAutoCompactSettingsRows } from "./RubatoAutoCompactSettings";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";
import { RubatoPhoneConnectWizard } from "./RubatoPhoneConnectWizard";
import { RubatoPhoneSettingsPanel } from "./RubatoPhoneSettings";
import { RubatoSectionScope } from "./rubatoSectionFilter";
import { RubatoSectionSizesSection } from "./RubatoSectionSizes";
import { SidebarMaterialSettingsRow } from "./RubatoSidebarMaterialRow";
import { SecretsSettingsPanel } from "./SecretsSettings";
import {
  AboutSettingsPanel,
  DiffsSettingsPanel,
  GeneralSettingsPanel,
  MaintenanceSettingsPanel,
  ThreadsSettingsPanel,
} from "./SettingsPanels";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { SnapShotSettings } from "./SnapShotSettings";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";
import { SourceControlSettingsPanel } from "./SourceControlSettings";
import { useHasSecretProvidersEnvironment } from "./useAvailableSettingsSearchItems";
import { WorktreesSettingsPanel } from "./WorktreesSettings";

/** AI › Sessions & Threads (Auto-compact promoted to top, followed by Threads settings) */
export function RubatoSessionsAndThreadsPage() {
  return (
    <SettingsPageContainer>
      <SettingsSection id="rubato-auto-compact" title="Auto-compact">
        <RubatoAutoCompactSettingsRows />
      </SettingsSection>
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
      <RubatoPhoneConnectWizard />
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

/** What the Sidebar tab shows instead of Display: General's sidebar section, the cards and the section sizes. */
const SIDEBAR_SECTION_IDS = ["sidebar", "section-sizes"];
const SIDEBAR_ROW_IDS = ["sidebar-row-layout", "sidebar-material"];

/**
 * Appearance & Alerts › Display.
 * Uses an exclude filter on GeneralSettingsPanel so any new upstream General section
 * added in future T3 pins automatically surfaces here instead of vanishing. What the
 * sidebar shows lives on its own tab (RubatoSidebarSettingsPage).
 */
export function RubatoDisplayAndSidebarPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope exclude={SIDEBAR_SECTION_IDS} excludeRows={SIDEBAR_ROW_IDS}>
        <AppearanceSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope exclude={["rubato-about", "notifications", "confirmations", ...SIDEBAR_SECTION_IDS]}>
        <GeneralSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/**
 * Appearance & Alerts › Sidebar: General's sidebar section (projects, Working and what it shows,
 * Recent, the sections' order), the thread cards and the sidebar's material, and the sections' sizes.
 */
export function RubatoSidebarSettingsPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope only={["sidebar"]}>
        <GeneralSettingsPanel />
      </RubatoSectionScope>
      <SettingsSection id="rubato-thread-cards" title="Thread cards">
        <SidebarRowLayoutRow />
        <SidebarMaterialSettingsRow />
      </SettingsSection>
      <RubatoSectionScope>
        <RubatoSectionSizesSection />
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

/** Dev & System › Git & Worktrees (Diffs & PRs -> Worktrees -> Source control) */
export function RubatoGitAndWorktreesPage() {
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <DiffsSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <WorktreesSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <SourceControlSettingsPanel />
      </RubatoSectionScope>
    </SettingsPageContainer>
  );
}

/** Dev & System › Advanced */
export function RubatoAdvancedSettingsPage() {
  const hasSecretProviders = useHasSecretProvidersEnvironment();
  return (
    <SettingsPageContainer>
      <RubatoSectionScope>
        <MaintenanceSettingsPanel />
      </RubatoSectionScope>
      <RubatoSectionScope>
        <LabsSettingsPanel />
      </RubatoSectionScope>
      {hasSecretProviders ? (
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
  const onboardingDismissed = useRubatoOnboardingDismissed();
  return (
    <SettingsPageContainer>
      <SettingsSection id="rubato-about" title="About">
        <RubatoAboutSection />
        <SettingsRow
          id="rubato-onboarding-visibility"
          title="Show Getting started in settings"
          description="Show the onboarding checklist tab in the settings sidebar."
          control={
            <Switch
              checked={!onboardingDismissed}
              onCheckedChange={(checked) => setRubatoOnboardingDismissed(!checked)}
              aria-label="Show Getting started in settings"
            />
          }
        />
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
