// Mobile: Settings > Threads gets a Default model row (and picker sheet) that reads and writes
// the same scoped server setting (`defaultModelSelection`) as PC Settings > Models.
export const mobileDefaultModelOverlays = [
  'apps/mobile/src/features/rubato-models/DefaultModelSettingsSection.tsx',
  'apps/mobile/src/features/rubato-models/defaultModelScope.ts',
  'apps/mobile/src/features/rubato-models/defaultModelScope.test.ts',
];

export const mobileDefaultModelEdits = {
  'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx': [
    [
      'import { AutoSettleSettingsRows } from "./ThreadSettingsSections";\n',
      'import { DefaultModelSettingsSection } from "../rubato-models/DefaultModelSettingsSection";\n',
    ],
    [
      '  threads: [\n    "defaultThreadEnvMode",\n',
      '  threads: [\n    "defaultModelSelection",\n    "defaultThreadEnvMode",\n',
      'replace',
    ],
    [
      '            {props.page === "threads" ? (\n              <>\n                <SettingsSection\n                  title={gt`Default workspace`}',
      '            {props.page === "threads" ? (\n              <>\n                <DefaultModelSettingsSection\n                  targets={displayTargets}\n                  projectSelected={projectSelected}\n                  disabled={disabledFor("defaultModelSelection")}\n                  pending={pendingWrites > 0}\n                  footer={managed("defaultModelSelection")}\n                  onWrite={write}\n                />\n                <SettingsSection\n                  title={gt`Default workspace`}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.test.tsx': [
    [
      'vi.mock("./components/AutoSettleDaysField", () => ({ AutoSettleDaysField: () => null }));\n',
      'vi.mock("../rubato-models/DefaultModelSettingsSection", () => ({ DefaultModelSettingsSection: () => null }));\n',
    ],
  ],
};
