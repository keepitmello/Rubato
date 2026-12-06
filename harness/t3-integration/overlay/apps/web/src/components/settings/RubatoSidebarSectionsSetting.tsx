// Rubato (sidebar-blocks-edits.mjs): Settings > Sidebar:
// whether Working lists the agents each thread runs, and how it draws the person's threads and the
// companions' leads: a card, two lines or one (status-board-edits.mjs),
// how many threads Recent shows, and putting the sidebar's sections back in
// their first order. The order itself is set by dragging a section's header in
// the sidebar (sidebar/RubatoSidebarBlockDrag.tsx). Both are device settings.
import { T } from "gt-react";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import {
  RECENT_LIMIT_MAX,
  RECENT_LIMIT_MIN,
  clampRecentLimit,
  isDefaultSidebarBlockOrder,
  resolveSidebarBlockOrder,
} from "../sidebar/rubatoSidebarBlocks";
import {
  WORKING_DENSITIES,
  WORKING_DENSITY_LABEL,
  type WorkingDensity,
  isWorkingDensity,
} from "../sidebar/rubatoWorkingDensity";
import { Button } from "../ui/button";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { SettingsRow } from "./settingsLayout";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useSearchableSetting } from "./settingsSearch";

function DensityChoice(props: { label: string; value: WorkingDensity; onChange: (value: WorkingDensity) => void }) {
  return (
    <ToggleGroup
      aria-label={props.label}
      variant="segmented"
      className="max-w-full overflow-x-auto"
      value={[props.value]}
      onValueChange={(next) => {
        const picked = (next as string[]).find((value) => value !== props.value);
        if (isWorkingDensity(picked)) props.onChange(picked);
      }}
    >
      {WORKING_DENSITIES.map((density) => (
        <Toggle key={density} value={density} className="px-2 sm:px-3">
          {WORKING_DENSITY_LABEL[density]}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

export function RubatoSidebarSectionsSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const setting = searchableSetting("rubato-show-companion-leads");
  const showCompanionLeads = useClientSettings((settings) => settings.rubatoShowCompanionLeads);
  const workingAgents = useClientSettings((settings) => settings.rubatoWorkingAgents);
  const workingAgentsSetting = searchableSetting("rubato-working-agents");
  const workingDensity = useClientSettings((settings) => settings.rubatoWorkingDensity);
  const companionDensity = useClientSettings((settings) => settings.rubatoCompanionDensity);
  const workingDensitySetting = searchableSetting("rubato-working-density");
  const companionDensitySetting = searchableSetting("rubato-companion-density");
  const recentLimit = useClientSettings((settings) => settings.rubatoRecentLimit);
  const stored = useClientSettings((settings) => settings.rubatoSidebarBlocks);
  const isDefaultOrder = isDefaultSidebarBlockOrder(resolveSidebarBlockOrder(stored));
  return (
    <>
      <SettingsRow
        {...workingAgentsSetting}
        description="Under each thread in Working, list the team members and subagents it runs right now. A thread stays in Working while they do."
        control={
          <Switch
            aria-label={workingAgentsSetting.title}
            checked={workingAgents}
            onCheckedChange={(value) => void updateClientSettings({ rubatoWorkingAgents: value })}
          />
        }
      />
      <SettingsRow
        {...workingDensitySetting}
        description="How Working shows your threads: a card, two lines or one."
        control={
          <DensityChoice
            label={workingDensitySetting.title}
            value={workingDensity}
            onChange={(value) => void updateClientSettings({ rubatoWorkingDensity: value })}
          />
        }
      />
      <SettingsRow
        {...companionDensitySetting}
        description="How Working shows the threads your companions started: a card, two lines or one."
        control={
          <DensityChoice
            label={companionDensitySetting.title}
            value={companionDensity}
            onChange={(value) => void updateClientSettings({ rubatoCompanionDensity: value })}
          />
        }
      />
      <SettingsRow
        {...setting}
        description={<T>When hidden, you can still open them from a companion chat. Notifications are separate.</T>}
        control={
          <Switch
            aria-label={setting.title}
            checked={showCompanionLeads}
            onCheckedChange={(value) => void updateClientSettings({ rubatoShowCompanionLeads: value })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("rubato-recent-limit")}
        description="How many threads from all projects Recent shows while the sidebar is narrowed to one project."
        control={
          <NumberField
            value={clampRecentLimit(recentLimit)}
            min={RECENT_LIMIT_MIN}
            max={RECENT_LIMIT_MAX}
            step={1}
            size="sm"
            className="w-28"
            onValueChange={(value) => {
              if (value === null) return;
              const next = clampRecentLimit(value);
              if (next !== recentLimit) void updateClientSettings({ rubatoRecentLimit: next });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement />
              <NumberFieldInput aria-label="Threads in Recent" />
              <NumberFieldIncrement />
            </NumberFieldGroup>
          </NumberField>
        }
      />
      <SettingsRow
        {...searchableSetting("rubato-sidebar-blocks")}
        description="Drag a section's header in the sidebar to move it: Recent, the project's threads, Working, Snoozed or Settled."
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={isDefaultOrder}
            onClick={() => void updateClientSettings({ rubatoSidebarBlocks: [] })}
          >
            Reset
          </Button>
        }
      />
    </>
  );
}
