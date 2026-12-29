import { Activity, type ReactNode } from "react";
import { useMatches } from "@tanstack/react-router";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { resolveThreadRouteRef } from "../../threadRoutes";

// Match the rendered room (not a pending navigation or a background thread).
// A narrow browser still needs the mobile sheet: it carries the rail's actions.
export function useThreadSidebarShown(showSidebar: boolean, viewportWidth: number) {
  const { companions } = useRubatoCompanion();
  const routeOwnsList = useMatches({ select: (matches) => {
    const route = matches.at(-1);
    if (route?.pathname === "/memory" || route?.pathname === "/memory/") return true;
    const ref = resolveThreadRouteRef(route?.params ?? {});
    return ref !== null && companions.some((item) => item.threadId === ref.threadId);
  } });
  return showSidebar && (viewportWidth < 768 || !routeOwnsList);
}

// Keep DOM scroll positions and local selections. Hidden activities also clean
// up listeners, unlike a CSS-only hide of the thread list and its resize rail.
export function RubatoThreadSidebar({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <Activity mode={shown ? "visible" : "hidden"}>{children}</Activity>;
}
