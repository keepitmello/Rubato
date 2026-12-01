// Switching a companion's model can either open a fresh context window (keeping all prior
// messages visible in the app UI while clearing the model's session context) or continue
// the existing conversation (which may miss the prompt cache and burn more usage).
import { useEffect, useId, useSyncExternalStore } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export type CompanionModelSwitchChoice = "fresh" | "continue" | "cancel";

interface PendingCompanionModelSwitch {
  readonly resolve: (choice: CompanionModelSwitchChoice) => void;
}

let pendingSwitch: PendingCompanionModelSwitch | null = null;
const listeners = new Set<() => void>();
const mountedHosts: string[] = [];

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): PendingCompanionModelSwitch | null {
  return pendingSwitch;
}

function getActiveHostId(): string | null {
  return mountedHosts[0] ?? null;
}

export function settleCompanionModelSwitch(choice: CompanionModelSwitchChoice): void {
  const current = pendingSwitch;
  if (!current) return;
  pendingSwitch = null;
  emit();
  current.resolve(choice);
}

/**
 * Prompts the user to either start a fresh context window or continue the existing
 * conversation when switching a companion's model.
 */
export function confirmCompanionModelSwitch(): Promise<CompanionModelSwitchChoice> {
  if (pendingSwitch !== null) {
    return Promise.resolve("cancel");
  }
  return new Promise<CompanionModelSwitchChoice>((resolve) => {
    pendingSwitch = { resolve };
    emit();
  });
}

export function RubatoCompanionModelSwitchHost() {
  const hostId = useId();
  const pending = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const activeHost = useSyncExternalStore(subscribe, getActiveHostId, () => null);

  useEffect(() => {
    mountedHosts.push(hostId);
    emit();
    return () => {
      const idx = mountedHosts.indexOf(hostId);
      if (idx >= 0) mountedHosts.splice(idx, 1);
      if (mountedHosts.length === 0 && pendingSwitch !== null) {
        settleCompanionModelSwitch("cancel");
      } else {
        emit();
      }
    };
  }, [hostId]);

  const open = pending !== null && (activeHost === hostId || activeHost === null);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) settleCompanionModelSwitch("cancel");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Switch companion model</AlertDialogTitle>
          <AlertDialogDescription>
            Start a fresh context window or continue the current conversation? Existing messages stay visible in the app.
          </AlertDialogDescription>
          <p className="text-amber-600 text-xs dark:text-amber-400">
            Continuing the conversation may miss the prompt cache and consume significantly more usage.
          </p>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button variant="outline" onClick={() => settleCompanionModelSwitch("continue")}>
            Continue conversation
          </Button>
          <Button variant="default" onClick={() => settleCompanionModelSwitch("fresh")}>
            Open in fresh context
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
