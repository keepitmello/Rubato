import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Option } from "effect";
import { useEffect, useRef } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { type DefaultsUpdateInfo, rubatoAgentAllocation } from "../../state/rubatoAgentAllocation";
import { usePreparedConnection } from "../../state/session";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const ALLOCATION_DEFAULTS_HANDLED_EVENT = "rubato:allocation-defaults-handled";

type AllocationToastId = ReturnType<typeof toastManager.add>;

/** Session-level dedupe so a version never re-pops in the same window session. */
const shownDefaultsVersions = new Set<string>();

/** Exposed for unit tests only. */
export function resetShownAllocationDefaultsVersions() {
  shownDefaultsVersions.clear();
}

function versionKey(environmentId: EnvironmentId, version: number): string {
  return `${environmentId}:${version}`;
}

export function emitAllocationDefaultsHandled(version?: number) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(ALLOCATION_DEFAULTS_HANDLED_EVENT, { detail: { version } }));
}

/**
 * Non-blocking one-time corner toast notifying users with customized agent allocation seats
 * when upstream recommended defaults have been updated.
 */
export function RubatoAllocationDefaultsNotice() {
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(primaryEnvironmentId);
  const readyEnvironmentId: EnvironmentId | null = Option.isSome(prepared) ? primaryEnvironmentId : null;

  const activeToastRef = useRef<{ readonly toastId: AllocationToastId; readonly key: string } | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    const onHandled = () => {
      const active = activeToastRef.current;
      if (active) {
        toastManager.close(active.toastId);
        activeToastRef.current = null;
      }
    };
    window.addEventListener(ALLOCATION_DEFAULTS_HANDLED_EVENT, onHandled);
    return () => {
      window.removeEventListener(ALLOCATION_DEFAULTS_HANDLED_EVENT, onHandled);
      if (activeToastRef.current) {
        toastManager.close(activeToastRef.current.toastId);
        activeToastRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!readyEnvironmentId) return;
    let cancelled = false;

    const closeActive = () => {
      const active = activeToastRef.current;
      if (active) {
        toastManager.close(active.toastId);
        activeToastRef.current = null;
      }
    };

    const showToast = (envId: EnvironmentId, info: DefaultsUpdateInfo) => {
      const key = versionKey(envId, info.version);
      if (shownDefaultsVersions.has(key) || activeToastRef.current?.key === key) return;
      shownDefaultsVersions.add(key);

      const handleAdopt = () => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        closeActive();
        void rubatoAgentAllocation
          .adoptDefaults(envId)
          .then(() => {
            emitAllocationDefaultsHandled(info.version);
            toastManager.add({
              type: "success",
              title: "Recommended defaults applied",
              description: "Your rules and notes were kept.",
            });
          })
          .catch((error) => {
            toastManager.add({
              type: "error",
              title: "Could not apply recommended defaults",
              description: error instanceof Error ? error.message : String(error),
            });
          })
          .finally(() => {
            inFlightRef.current = false;
          });
      };

      const handleKeep = () => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        closeActive();
        void rubatoAgentAllocation
          .dismissDefaultsUpdate(envId)
          .then(() => {
            emitAllocationDefaultsHandled(info.version);
          })
          .catch((error) => {
            toastManager.add({
              type: "error",
              title: "Could not save your choice",
              description: error instanceof Error ? error.message : String(error),
            });
          })
          .finally(() => {
            inFlightRef.current = false;
          });
      };

      const handleOpenSettings = () => {
        closeActive();
        void navigate({ to: "/settings/models" });
      };

      const toastId = toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "Recommended model defaults updated",
          description: info.summary ? (
            <span className="block space-y-0.5">
              <span className="block">{info.summary}</span>
              <span className="block">Your customized seats were kept.</span>
            </span>
          ) : (
            "Your customized seats were kept. You can adopt the new defaults while keeping your rules and notes."
          ),
          timeout: 0,
          actionProps: {
            children: "Use defaults",
            onClick: handleAdopt,
          },
          actionVariant: "default",
          data: {
            hideCopyButton: true,
            secondaryActionProps: {
              children: "Keep current",
              onClick: handleKeep,
            },
            secondaryActionVariant: "outline",
            additionalActions: [
              {
                id: "open-settings",
                props: {
                  children: "Settings",
                  onClick: handleOpenSettings,
                },
              },
            ],
            onClose: () => {
              activeToastRef.current = null;
            },
          },
        }),
      );
      activeToastRef.current = { toastId, key };
    };

    void rubatoAgentAllocation
      .status(readyEnvironmentId)
      .then((status) => {
        if (cancelled) return;
        if (status.defaultsUpdate?.available) {
          showToast(readyEnvironmentId, status.defaultsUpdate);
        }
      })
      .catch(() => {
        // Non-blocking notice: ignore transient fetch errors on startup.
      });

    return () => {
      cancelled = true;
    };
  }, [navigate, readyEnvironmentId]);

  return null;
}
