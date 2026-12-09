// Rubato: the sidebar's update button in a packaged Rubato. It drives the app's one release updater
// (state/rubatoRelease.ts), the same one Settings > About drives: press to check, watch the
// download, press again to restart into the new version. T3's button (SidebarUpdatePill) stays for
// the source-built app, where this updater does not run.
import type { ReactNode } from "react";
import { useState } from "react";
import { TriangleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import {
  describeRubatoRelease,
  runRubatoReleaseAction,
  useRubatoRelease,
} from "../../state/rubatoRelease";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SidebarMenuItem } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { DesktopUpdateStatusIcon } from "./DesktopUpdateStatusIcon";

/** The packaged app's button, or `fallback` (T3's) where no release updater runs. */
export function RubatoSidebarUpdateSlot({ fallback }: { readonly fallback: ReactNode }) {
  const release = useRubatoRelease();
  // Neither button until the desktop says which updater runs, so T3's never flashes in.
  if (!release.known) return null;
  if (!release.packaged || !release.bridge || !release.state) return <>{fallback}</>;
  return <RubatoSidebarUpdatePill bridge={release.bridge} state={release.state} />;
}

function RubatoSidebarUpdatePill({
  bridge,
  state,
}: {
  readonly bridge: NonNullable<ReturnType<typeof useRubatoRelease>["bridge"]>;
  readonly state: NonNullable<ReturnType<typeof useRubatoRelease>["state"]>;
}) {
  const [pending, setPending] = useState(false);
  if (state.phase === "disabled") return null;
  const view = describeRubatoRelease(state);
  const disabled = pending || view.busy || view.action === "none";
  const highlighted = view.icon !== "idle" || view.tone === "error";

  const press = async () => {
    if (disabled) return;
    setPending(true);
    const error = await runRubatoReleaseAction(bridge, view.action);
    // An accepted install quits the app; a refusal (a call, running work) stays here.
    setPending(false);
    if (error)
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: view.action === "install" ? "Could not install the update" : "Could not check for updates",
          description: error,
        }),
      );
  };

  return (
    <SidebarMenuItem className="ml-auto shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={view.line}
              aria-disabled={disabled || undefined}
              data-rubato-release-phase={state.phase}
              className={cn(
                "relative inline-flex size-8 items-center justify-center rounded-full outline-hidden ring-ring transition-colors focus-visible:ring-2 focus-visible:ring-inset",
                disabled ? "cursor-not-allowed" : "cursor-pointer",
                highlighted
                  ? cn("bg-sidebar-control-surface text-sidebar-foreground", !disabled && "hover:bg-sidebar-row-hover")
                  : cn("text-(--sidebar-icon-color)", !disabled && "hover:bg-sidebar-row-hover hover:text-sidebar-foreground"),
              )}
              onClick={() => void press()}
            >
              {view.tone === "error" && view.icon === "idle" ? (
                <TriangleAlertIcon className="size-4 text-destructive" />
              ) : (
                <DesktopUpdateStatusIcon
                  downloadPercent={state.downloadPercent}
                  isCheckAnimating={state.phase === "checking" || (pending && view.action === "check")}
                  status={pending && view.action === "check" ? "checking" : view.icon}
                />
              )}
            </button>
          }
        />
        <TooltipPopup align="center" side="top" variant={highlighted ? "glass" : "default"}>
          <span className="whitespace-pre-line">{view.line}</span>
        </TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}
