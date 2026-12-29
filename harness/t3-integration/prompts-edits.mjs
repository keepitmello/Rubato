// Settings › Prompts (/settings/prompts): user-level ~/.rubato/AGENTS.md and
// editable lead system prompt with reset to default.
export const promptsOverlays = [
  'apps/web/src/state/rubatoPrompts.ts',
  'apps/web/src/components/settings/RubatoPromptsSettings.tsx',
  'apps/web/src/components/settings/RubatoPromptsSettings.test.tsx',
  'apps/web/src/routes/_chat.settings.prompts.tsx',
];

export const promptsEdits = {
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoPromptsRouteLayer } from "./RubatoServiceRoute.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoPromptsRouteLayer,\n'],
  ],
};
