import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const CATALOG_IMPORT = 'import { admitPickerItems, isPickerProviderAllowed, modelPickerLabel, sortModelItems } from "../../../rubato-features/model-picker/catalog.mjs";';

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error("[model-picker:" + label + "] expected anchor is missing");
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error("[model-picker:" + label + "] expected anchor is ambiguous");
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) throw new Error("[model-picker:" + label + "] expected pristine feature seam");
}

const IMPORT_BEFORE = 'import { keyDisplayText, keyHint } from "./keybinding-hints.js";\n';
const IMPORT_AFTER = IMPORT_BEFORE + CATALOG_IMPORT + '\n';

const SORT_BEFORE = `    sortModels(models) {\n        const sorted = [...models];\n        // Sort: current model first, default model second, then by provider.\n        sorted.sort((a, b) => {\n            const aIsCurrent = modelsAreEqual(this.currentModel, a.model);\n            const bIsCurrent = modelsAreEqual(this.currentModel, b.model);\n            if (aIsCurrent && !bIsCurrent)\n                return -1;\n            if (!aIsCurrent && bIsCurrent)\n                return 1;\n            const aIsDefault = this.isDefaultModel(a.model);\n            const bIsDefault = this.isDefaultModel(b.model);\n            if (aIsDefault && !bIsDefault)\n                return -1;\n            if (!aIsDefault && bIsDefault)\n                return 1;\n            return a.provider.localeCompare(b.provider);\n        });\n        return sorted;\n    }`;
const SORT_AFTER = `    sortModels(models) {\n        return sortModelItems(admitPickerItems(models, this.currentModel, modelsAreEqual));\n    }`;

const LABEL_BEFORE = '            const modelText = isSelected ? theme.fg("accent", item.id) : item.id;';
const LABEL_AFTER = '            const label = modelPickerLabel(item);\n            const modelText = isSelected ? theme.fg("accent", label) : label;';

export function patchModelSelector(source) {
  unpatched(source, CATALOG_IMPORT, "catalog-import");
  let next = replaceOnce(source, IMPORT_BEFORE, IMPORT_AFTER, "catalog-import");
  next = replaceOnce(next, "        this.scopedModels = scopedModels;",
    "        scopedModels = scopedModels.filter(({ model }) => isPickerProviderAllowed(model.provider));\n        this.scopedModels = scopedModels;", "saved-scope");
  next = replaceOnce(next, SORT_BEFORE, SORT_AFTER, "sortModels");
  return replaceOnce(next, LABEL_BEFORE, LABEL_AFTER, "picker-label");
}

export const files = Object.freeze([
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/rubato-features/model-picker/model-label.mjs",
    sourcePath: fileURLToPath(new URL("../../../../packages/model-core/src/model-label.mjs", import.meta.url)),
  }),
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/rubato-features/model-picker/product-model-catalog.mjs",
    sourcePath: fileURLToPath(new URL("../../../../packages/model-core/src/product-model-catalog.mjs", import.meta.url)),
  }),
  Object.freeze({
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/rubato-features/model-picker/catalog.mjs",
    sourcePath: fileURLToPath(new URL("./catalog.mjs", import.meta.url)),
  }),
]);

export const patches = Object.freeze([
  Object.freeze({
    id: "model-picker:selector",
    packageName: PACKAGE_NAME,
    version: VERSION,
    path: "dist/modes/interactive/components/model-selector.js",
    preimageSha256: "f2deb8dd51525d6093f55d79f54d1e0d57c8019f336475ff4feb51b13819a59e",
    apply: patchModelSelector,
  }),
]);

export const feature = Object.freeze({ id: "model-picker", patches, files });
export default feature;
