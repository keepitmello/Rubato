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

// One synchronization per window, including settings and ordinary threads. The host
// layer must not overwrite T3's local theme, split palettes or system preference.
export function useRubatoAppThemeSync(): void {
  const host = useReadyEnvironmentId();
  useEffect(() => {
    if (!host) return;
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    let active: RubatoAppThemeState | null = null;
    let style: HTMLStyleElement | undefined;
    let unsubscribe: (() => void) | undefined;
    let last = "";

    function paint() {
      if (!active) return;
      style?.remove();
      // T3 paints a temporary preview while a local theme is being designed.
      if (root.dataset.themeId === THEME_PREVIEW_ID) return;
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
      for (const key of RUBATO_THEME_OVERRIDE_TOKENS) {
        const value = active.overrides?.[key];
        if (value && CSS.supports("color", value))
          root.style.setProperty(getThemeColorVariable(key), value);
      }
      const css = sanitizeAppThemeCss(active.customCss);
      if (css) {
        style ??= document.createElement("style");
        style.dataset.rubatoAppTheme = "";
        style.textContent = css;
        document.head.append(style);
      }
      syncBrowserChromeTheme();
    }
    function restore() {
      if (!active) return;
      active = null;
      unsubscribe?.();
      system.removeEventListener("change", paint);
      style?.remove();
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
        // T3 notifies mid-paint when it leaves preview. Reapply only after that paint completes.
        unsubscribe = subscribeRenderedAppearance(() => queueMicrotask(paint));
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
