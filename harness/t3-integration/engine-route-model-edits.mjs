import { PRODUCT_MODEL_ORDER, productCatalogLabel } from '../../packages/model-core/src/product-model-catalog.mjs';

// A routed thread can open before the host lists its models. Give both clients the same
// fallback names as the live picker, without bundling the engine or maintaining a second list.
const agyLabels = Object.fromEntries(PRODUCT_MODEL_ORDER.agy.map((id) => [id, productCatalogLabel({ provider: 'agy', id })]));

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
  'packages/shared/src/model.ts': [
    ['export function formatModelSlugName(',
      `export const rubatoAgyModelLabels: Readonly<Record<string, string>> = ${JSON.stringify(agyLabels, null, 2)};\n\n`],
  ],
  'packages/shared/package.json': [
    ['    "./socketFrameParts": "./src/socketFrameParts.ts",\n',
      '    "./rubatoEngineRouteModel": {\n      "types": "./src/rubatoEngineRouteModel.ts",\n      "import": "./src/rubatoEngineRouteModel.ts"\n    },\n'],
  ],
};
