// Settings > 기억. The page, its route and its server route are ours; the edits
// below only register them: a nav entry, a device-only page (no scope picker),
// the route in the generated tree, and the HTTP route on the server.
export const memoryOverlays = [
  'apps/server/src/RubatoMemory.ts',
  'apps/server/src/RubatoMemory.test.ts',
  'apps/web/src/state/rubatoMemory.ts',
  'apps/web/src/state/rubatoWorkMemory.ts',
  'apps/web/src/components/RubatoMemoryRelay.tsx',
  'apps/web/src/components/RubatoMemoryRelay.test.tsx',
  // A companion's own records, read for the memory page and Segno's room panel; sends go through its conversation.
  'apps/web/src/state/rubatoSegnoMemory.ts',
  // Auth for fetches to Rubato routes; the voice client uses it too.
  'apps/web/src/state/rubatoHttp.ts',
  'apps/web/src/state/rubatoHttp.test.ts',
  // The page by whose memory it is (RubatoMemoryPage) and its views; RubatoMemorySettings keeps the pieces other pages reuse.
  'apps/web/src/components/settings/RubatoMemoryPage.tsx',
  'apps/web/src/components/settings/RubatoMemoryPage.logic.ts',
  'apps/web/src/components/settings/RubatoMemoryPage.logic.test.ts',
  'apps/web/src/components/settings/RubatoMemoryOverview.test.tsx',
  'apps/web/src/components/settings/RubatoMemoryWorkspace.browser.test.tsx',
  'apps/web/src/components/settings/RubatoMemoryParts.tsx',
  'apps/web/src/components/settings/RubatoMemoryProjects.tsx',
  'apps/web/src/components/settings/RubatoMemorySegno.tsx',
  'apps/web/src/components/settings/RubatoMemoryDream.tsx',
  'apps/web/src/components/settings/RubatoMePages.tsx',
  'apps/web/src/components/settings/RubatoCompanionUpkeep.tsx',
  'apps/web/src/components/settings/RubatoDreamLink.tsx',
  'apps/web/src/components/settings/RubatoDreamControls.tsx',
  'apps/web/src/components/settings/RubatoUpkeep.test.tsx',
  'apps/web/src/components/settings/RubatoMemorySettings.tsx',
  'apps/web/src/components/settings/RubatoMemorySettings.logic.ts',
  'apps/web/src/components/settings/RubatoMemorySettings.logic.test.ts',
  'apps/web/src/components/settings/RubatoMemoryIntro.tsx',
  'apps/web/src/components/settings/RubatoSkillProposals.tsx',
  'apps/web/src/components/settings/RubatoSkillProposals.test.tsx',
  'apps/web/src/components/settings/RubatoUserMemory.tsx',
  'apps/web/src/components/settings/RubatoMemoryMe.test.tsx',
  'apps/web/src/components/settings/RubatoMemoryFileViewer.test.tsx',
  'apps/web/src/components/settings/RubatoUserMemory.logic.ts',
  'apps/web/src/components/settings/RubatoUserMemory.logic.test.ts',
  'apps/web/src/routes/_chat.settings.memory.tsx',
];

export const memoryEdits = {
  // The one-time dream introduction sits with the app's other root dialogs.
  'apps/web/src/routes/__root.tsx': [
    ['import { SshPasswordPromptDialog } from "../components/desktop/SshPasswordPromptDialog";',
      'import { RubatoMemoryIntro } from "../components/settings/RubatoMemoryIntro";\nimport { RubatoMemoryRelay } from "../components/RubatoMemoryRelay";\n'],
    ['      <SshPasswordPromptDialog />', '      <RubatoMemoryIntro />\n      <RubatoMemoryRelay />\n'],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoMemoryRouteLayer } from "./RubatoMemory.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoMemoryRouteLayer,\n'],
  ],

};
