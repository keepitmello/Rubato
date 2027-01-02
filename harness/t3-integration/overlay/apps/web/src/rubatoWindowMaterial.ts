// Rubato (window-material-edits.mjs): the sidebar material as the page sees it.
// The desktop preload says which material the window was made with; the saved
// setting says which one the person wants. `html[data-window-material]` carries
// what the window shows now, and rubatoWindowMaterial.css paints for it.
import {
  liveSidebarMaterial,
  parseWindowMaterialArgument,
  pickSidebarMaterial,
  type WindowMaterialState,
} from "@t3tools/contracts";
import {
  RUBATO_THEME_OVERRIDE_TOKENS,
  sanitizeAppThemeCss,
  type RubatoAppThemeState,
} from "@t3tools/shared/rubatoCompanionApps";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { themeCssValueFetches, themeCssWithoutDeclarations } from "@t3tools/shared/themeCss";
import { useEffect } from "react";
import {
  getThemeSnapshot,
  refreshTheme,
  subscribeRenderedAppearance,
  syncBrowserChromeTheme,
} from "./hooks/useTheme";
import { useReadyEnvironmentId } from "./state/rubatoCompanion";
import { postRubato } from "./state/rubatoHttp";
import {
  applyThemePalette,
  getThemeColorVariable,
  resolveDesktopTheme,
  resolveThemeHalf,
  THEME_PREVIEW_ID,
} from "./themePalette";

import { useClientSettings } from "./hooks/useSettings";

declare global {
  interface Window {
    readonly rubatoWindowMaterial?: { readonly argument: string };
  }
}

function readWindowMaterialState(): WindowMaterialState | null {
  if (typeof window === "undefined") return null;
  const argument = window.rubatoWindowMaterial?.argument;
  return argument === undefined ? null : parseWindowMaterialArgument([argument]);
}

/** Null outside the desktop app: a browser tab has no window material. */
export const windowMaterialState = readWindowMaterialState();

// T3's themeCss.ts owns a single sheet and keeps its two cleaning passes private.
// Use the same scanner, dropping fetch candidates before a later longhand can hide
// a var() shorthand from CSSOM. Room CSS doesn't need escapes or remote assets.
function withoutFetchingShorthands(css: string): string {
  return themeCssWithoutDeclarations(css, themeCssValueFetches);
}

function stripFetches(parent: CSSStyleSheet | CSSGroupingRule | CSSStyleRule): void {
  function clean(rule: CSSRule) {
    if (!("style" in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
    const style = rule.style;
    for (let i = style.length - 1; i >= 0; i--) {
      const property = style.item(i);
      if (themeCssValueFetches(style.getPropertyValue(property))) style.removeProperty(property);
    }
    return true;
  }
  for (let i = parent.cssRules.length - 1; i >= 0; i--) {
    const rule = parent.cssRules[i];
    if (!rule) continue;
    const hasStyle = clean(rule);
    if (rule instanceof CSSStyleRule || rule instanceof CSSGroupingRule) {
      stripFetches(rule);
    } else if (rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) clean(frame);
    } else if (rule instanceof CSSPropertyRule) {
      if (themeCssValueFetches(rule.initialValue ?? "")) parent.deleteRule(i);
    } else if (
      !hasStyle &&
      !(rule instanceof CSSLayerStatementRule) &&
      !(rule instanceof CSSNamespaceRule)
    ) {
      parent.deleteRule(i);
    }
  }
}

// Parse and clean off-document. Constructed sheets cannot import other sheets.
export function adoptRubatoCss(css: string): (() => void) | undefined {
  if (!css || typeof CSSStyleSheet === "undefined" || !document.adoptedStyleSheets) return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(withoutFetchingShorthands(css));
    stripFetches(sheet);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    };
  } catch {
    // A browser that cannot inspect every rule must not apply a partial sheet.
    return;
  }
}

export function useRubatoWindowMaterialSync(): void {
  useRubatoAppThemeSync();
  const saved = useClientSettings((settings) => settings.sidebarMaterial);
  useEffect(() => {
    const root = document.documentElement;
    if (windowMaterialState === null) {
      delete root.dataset.windowMaterial;
      return;
    }
    root.dataset.windowMaterial = liveSidebarMaterial(
      windowMaterialState.active,
      pickSidebarMaterial(saved, windowMaterialState),
    );
  }, [saved]);
}

// A system colour change or a temporary palette preview is not a Settings choice.
function localThemeChoice() {
  const { theme, appearanceMode, themeHalves } = getThemeSnapshot();
  return JSON.stringify([theme, appearanceMode, themeHalves?.light, themeHalves?.dark]);
}

// One synchronization per window, including settings and ordinary threads. The host
// layer must not overwrite T3's local theme, split palettes or system preference.
export function useRubatoAppThemeSync(): void {
  const host = useReadyEnvironmentId();
  useEffect(() => {
    if (!host) return;
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const yieldedKey = `rubato:local-theme-after:${host}`;
    let active: RubatoAppThemeState | null = null;
    let removeCss: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    let nativeOverride: RubatoAppThemeState["appearance"] = null;
    let last = "";

    function syncNative(appearance: RubatoAppThemeState["appearance"]) {
      if (nativeOverride === appearance || !window.desktopBridge?.setTheme) return;
      nativeOverride = appearance;
      // T3 caches its last native preference. Restore it explicitly when a host
      // override ends, even if T3 considers the preference unchanged.
      const { theme, followSystem, appearanceMode, themeHalves } = getThemeSnapshot();
      const mode = appearance ?? resolveDesktopTheme(theme, followSystem, appearanceMode, themeHalves);
      void window.desktopBridge.setTheme(mode).catch(() => {
        if (nativeOverride === appearance) nativeOverride = null;
      });
    }

    function paint() {
      if (!active) return;
      removeCss?.();
      removeCss = undefined;
      // T3 paints a temporary preview while a local theme is being designed.
      if (root.dataset.themeId === THEME_PREVIEW_ID) {
        syncNative(null);
        return;
      }
      const local = getThemeSnapshot();
      const mode =
        active.appearance === "system"
          ? system.matches
            ? "dark"
            : "light"
          : (active.appearance ?? local.resolvedTheme);
      const id = active.themeId ?? resolveThemeHalf(local.theme, local.themeHalves, mode);
      applyThemePalette(id, mode);
      root.classList.toggle("dark", mode === "dark");
      syncNative(active.appearance);
      for (const key of RUBATO_THEME_OVERRIDE_TOKENS) {
        const value = active.overrides?.[key];
        if (value && !themeCssValueFetches(value) && CSS.supports("color", value))
          root.style.setProperty(getThemeColorVariable(key), value);
      }
      removeCss = adoptRubatoCss(sanitizeAppThemeCss(active.customCss));
      syncBrowserChromeTheme();
    }
    function restore() {
      if (!active) return;
      active = null;
      unsubscribe?.();
      system.removeEventListener("change", paint);
      removeCss?.();
      syncNative(null);
      refreshTheme({ preservePreview: true });
    }
    const stop = startRoomPoll(4_000, async (signal) => {
      if (document.hidden) return;
      const { theme } = await postRubato<{ theme: RubatoAppThemeState }>(
        host,
        "/rubato/companion",
        "theme",
        { action: "get" },
        "app themes",
        signal,
      );
      if (signal.aborted || !theme) return;
      const signature = JSON.stringify(theme);
      if (last === signature) return;
      last = signature;
      // A local choice wins over this revision, including across window reloads.
      // A later companion save gets a new updatedAt, even for the same palette.
      try {
        if (theme.updatedAt && localStorage.getItem(yieldedKey) === theme.updatedAt) {
          restore();
          return;
        }
      } catch {
        // With storage disabled, `last` still protects the current window.
      }
      if (
        !theme.themeId &&
        !theme.appearance &&
        !theme.customCss &&
        !Object.keys(theme.overrides ?? {}).length
      ) {
        restore();
        return;
      }
      if (!active) {
        const choice = localThemeChoice();
        unsubscribe = subscribeRenderedAppearance(() => {
          if (choice !== localThemeChoice()) {
            try {
              if (active?.updatedAt) localStorage.setItem(yieldedKey, active.updatedAt);
            } catch {
              // As above, no persistence if storage is disabled.
            }
            restore();
            return;
          }
          // T3 notifies mid-paint when it leaves preview. Wait for it to finish.
          queueMicrotask(paint);
        });
        system.addEventListener("change", paint);
      }
      active = theme;
      paint();
    });
    return () => {
      stop();
      restore();
    };
  }, [host]);
}
