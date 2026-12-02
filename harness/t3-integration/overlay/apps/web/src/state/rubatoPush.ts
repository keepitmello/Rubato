import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";

import { postRubato } from "./rubatoHttp";

const route = "/rubato/push";
const subject = "notification settings";
const FOCUS_HEARTBEAT_MS = 20_000;

export interface RubatoPushStatus {
  readonly desktopCompanionThreads: boolean;
  readonly suppressMobileWhenDesktopFocused: boolean;
}

export const rubatoPush = {
  status: (env: EnvironmentId) =>
    postRubato<RubatoPushStatus>(env, route, "status", {}, subject),
  setDesktopCompanionThreads: (env: EnvironmentId, enabled: boolean) =>
    postRubato<{ enabled: boolean }>(env, route, "desktop-companion-threads", { enabled }, subject),
  setSuppressMobileWhenDesktopFocused: (env: EnvironmentId, enabled: boolean) =>
    postRubato<{ suppressMobileWhenDesktopFocused: boolean }>(
      env,
      route,
      "settings",
      { suppressMobileWhenDesktopFocused: enabled },
      subject,
    ),
  desktopThreadMuted: (env: EnvironmentId, threadId: ThreadId) =>
    postRubato<{ muted: boolean }>(env, route, "desktop-thread-muted", { threadId }, subject)
      .then(({ muted }) => muted, () => false),
  reportDesktopFocus: (env: EnvironmentId, focused: boolean) =>
    postRubato<{ focused: boolean }>(env, route, "desktop-focus", { focused }, subject)
      .then(() => undefined, () => undefined),
};

/**
 * Reports whether the desktop app window is currently focused to the Mac push service,
 * so paired phones can stay quiet while the user is actively working on this PC.
 */
export function useDesktopFocusSync(env: EnvironmentId | null, enabled: boolean) {
  useEffect(() => {
    if (!env || !enabled || typeof window === "undefined" || typeof document === "undefined") return;
    let heartbeat: number | null = null;
    const isFocused = () => document.visibilityState === "visible" && document.hasFocus();
    const stopHeartbeat = () => {
      if (heartbeat !== null) {
        window.clearInterval(heartbeat);
        heartbeat = null;
      }
    };
    const send = (focused: boolean) => {
      void rubatoPush.reportDesktopFocus(env, focused);
      if (focused) {
        if (heartbeat === null) {
          heartbeat = window.setInterval(() => {
            if (isFocused()) void rubatoPush.reportDesktopFocus(env, true);
            else stopHeartbeat();
          }, FOCUS_HEARTBEAT_MS);
        }
      } else {
        stopHeartbeat();
      }
    };
    const sync = () => send(isFocused());
    const onFocus = () => send(true);
    const onBlur = () => send(false);
    const onVisibility = () => sync();
    const onPageHide = () => send(false);

    sync();
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopHeartbeat();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      void rubatoPush.reportDesktopFocus(env, false);
    };
  }, [env, enabled]);
}
