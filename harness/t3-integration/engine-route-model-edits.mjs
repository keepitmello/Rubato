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
    ['    "./socketFrameParts": "./src/socketFrameParts.ts",\n',
      '    "./rubatoEngineRouteModel": {\n      "types": "./src/rubatoEngineRouteModel.ts",\n      "import": "./src/rubatoEngineRouteModel.ts"\n    },\n'],
  ],
};
