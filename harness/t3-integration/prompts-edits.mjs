// Settings › Prompts (/settings/prompts): user-level ~/.rubato/AGENTS.md and
// editable lead system prompt with reset to default.
export const promptsOverlays = [
  'apps/web/src/state/rubatoPrompts.ts',
  'apps/web/src/components/settings/RubatoPromptsSettings.tsx',
  'apps/web/src/routes/_chat.settings.prompts.tsx',
];

export const promptsEdits = {
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoPromptsRouteLayer } from "./RubatoServiceRoute.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoPromptsRouteLayer,\n'],
  ],
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['  | "/settings/chat"\n', '  | "/settings/prompts"\n'],
    ['  "/settings/chat": msg("Chat"),\n', '  "/settings/prompts": msg("Prompts"),\n'],
    ['  "/settings/chat": null,\n', '  "/settings/prompts": null,\n'],
    ['      "/settings/companion",\n      "/settings/providers",\n',
      '      "/settings/companion",\n      "/settings/prompts",\n      "/settings/providers",\n', 'replace'],
    ['  {\n    id: "rubato-models",\n',
      [
        '  {',
        '    id: "rubato-user-agents",',
        '    title: "User AGENTS.md",',
        '    to: "/settings/prompts",',
        '    searchTerms: ["agents.md user instructions system prompt append 사용자 지침 시스템프롬프트 프롬프트"],',
        '  },',
        '  {',
        '    id: "rubato-lead-system-prompt",',
        '    title: "Lead system prompt",',
        '    to: "/settings/prompts",',
        '    searchTerms: ["lead system prompt edit reset default 리드 시스템프롬프트 기본값 되돌리기 편집"],',
        '  },',
        '  {',
        '    id: "rubato-session-prompts",',
        '    title: "New conversation system prompts",',
        '    to: "/settings/prompts",',
        '    searchTerms: ["system prompt register file new conversation helena soul 시스템프롬프트 등록 파일 새 대화 헬레나"],',
        '  },',
        '',
      ].join('\n')],
  ],
  'apps/web/src/components/settings/SettingsSidebarNav.tsx': [
    ['  FileDiffIcon,\n', '  FileDiffIcon,\n  FileTextIcon,\n', 'replace'],
    ['  "/settings/chat": MessageSquareTextIcon,\n', '  "/settings/prompts": FileTextIcon,\n'],
  ],
  'apps/web/src/components/settings/SettingsScopeSentence.tsx': [
    ['  "/settings/about",\n', '  "/settings/about",\n  "/settings/prompts",\n', 'replace'],
  ],
};
