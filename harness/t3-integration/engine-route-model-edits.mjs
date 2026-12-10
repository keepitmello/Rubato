// A Rubato thread the engine runs on an Antigravity route (a Neon lead Segno, Roo or an Agent opened)
// shows that route's model, account and effort in the composer, and sends that same selection, instead
// of Rubato's default (rubatoEngineRouteModel.ts). Applied after companion-edits.mjs, whose composer
// lines it anchors on.
export const engineRouteModelOverlays = [
  'packages/shared/src/rubatoEngineRouteModel.ts',
  'apps/web/src/components/chat/rubatoEngineRouteModel.ts',
  'apps/web/src/components/chat/rubatoEngineRouteModel.test.ts',
];

export const engineRouteModelEdits = {
  'packages/shared/package.json': [
    ['    "./socketFrameParts": {\n',
      '    "./rubatoEngineRouteModel": {\n      "types": "./src/rubatoEngineRouteModel.ts",\n      "import": "./src/rubatoEngineRouteModel.ts"\n    },\n'],
  ],
  'apps/web/src/components/chat/ChatComposer.tsx': [
    ['import { useCompanionActiveModelSelection } from "../../state/rubatoCompanion";\n',
      'import { withEngineRouteModel } from "./rubatoEngineRouteModel";\n'],
    ['  const effectiveThreadModelSelection = companionActiveModelSelection ?? activeThreadModelSelection;\n',
      '  const effectiveThreadModelSelection = companionActiveModelSelection ?? activeThreadModelSelection;\n'
        + '  const composerProviderStatuses = withEngineRouteModel(providerStatuses, effectiveThreadModelSelection);\n',
      'replace'],
    ['  } = useComposerProviderModel({\n    providerStatuses,\n',
      '  } = useComposerProviderModel({\n    providerStatuses: composerProviderStatuses,\n',
      'replace'],
  ],
};
