export {
  PRODUCT_PROVIDER_ORDER as PROVIDER_ORDER,
  PRODUCT_MODEL_ORDER as MODEL_ORDER,
  admitProductCatalogItems,
  catalogSlugs,
  sortProductCatalogItems as sortModelItems,
  productCatalogLabel as modelPickerLabel,
} from "./product-model-catalog.mjs";

import { admitProductCatalogItems } from "./product-model-catalog.mjs";

// A saved scope may still contain the old model object even when its provider
// is no longer registered. Neither the scope nor the current-model exception
// should put the subscription provider back in the selector.
export function isPickerProviderAllowed(provider) {
  return provider !== "google-ai-ultra";
}

export function admitPickerItems(models, currentModel, modelsAreEqual) {
  return admitProductCatalogItems(models.filter(item => isPickerProviderAllowed(item.provider)), {
    keep: (item) => currentModel != null && modelsAreEqual(currentModel, item.model),
  });
}
