// Resuming a thread whose prompt cache has gone cold pays for the full prompt again.
// Before sending a message into a cold session, ask for confirmation with the current
// context size so an accidental send never burns cache unexpectedly.
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { useEffect, useSyncExternalStore } from "react";

import { formatContextWindowTokens } from "~/lib/contextWindow";
import type { RubatoCacheSnapshot } from "~/state/rubatoSessionState";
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
import { rubatoCacheIsCold } from "./RubatoCacheSection";

interface PendingColdCacheConfirm {
  readonly threadKey: string;
  readonly description: string;
  readonly resolve: (confirmed: boolean) => void;
}

let pendingConfirm: PendingColdCacheConfirm | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): PendingColdCacheConfirm | null {
  return pendingConfirm;
}

function formatPercentage(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value < 10) return `${value.toFixed(1).replace(/\.0$/, "")}`;
  return `${Math.round(value)}`;
}

export function formatColdCacheDescription(
  contextWindow: ContextWindowSnapshot | null | undefined,
  locale?: string | undefined,
): string {
  const usedTokens = contextWindow?.usedTokens ?? null;
  if (usedTokens !== null && Number.isFinite(usedTokens) && usedTokens > 0) {
    const tokens = formatContextWindowTokens(usedTokens, locale);
    const percent = formatPercentage(contextWindow?.usedPercentage ?? null);
    if (percent !== null) {
      return `Sending now reloads ${tokens} (${percent}%) of this conversation and uses more quota. Send anyway?`;
    }
    return `Sending now reloads ${tokens} of this conversation and uses more quota. Send anyway?`;
  }
  return "Sending now reloads this conversation and uses more quota. Send anyway?";
}

export function settleRubatoColdCacheConfirm(confirmed: boolean): void {
  const current = pendingConfirm;
  if (!current) return;
  pendingConfirm = null;
  emit();
  current.resolve(confirmed);
}

/**
 * Asks before sending into a session whose prompt cache is cold.
 * Resolves `true` immediately when the cache is warm or unknown.
 */
export function confirmRubatoColdCacheSend(input: {
  readonly threadKey: string;
  readonly cache: RubatoCacheSnapshot | null | undefined;
  readonly contextWindow: ContextWindowSnapshot | null | undefined;
  readonly now?: number;
}): Promise<boolean> {
  if (!rubatoCacheIsCold(input.cache, input.now ?? Date.now())) {
    return Promise.resolve(true);
  }
  // Avoid stacking a second dialog while one is already waiting on the user.
  if (pendingConfirm !== null) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    pendingConfirm = {
      threadKey: input.threadKey,
      description: formatColdCacheDescription(input.contextWindow),
      resolve,
    };
    emit();
  });
}

export function RubatoColdCacheConfirmHost(props: { readonly threadKey: string | null }) {
  const pending = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const open = pending !== null && props.threadKey !== null && pending.threadKey === props.threadKey;

  // Switching away from the thread cancels the pending confirmation cleanly.
  useEffect(() => {
    if (pending !== null && pending.threadKey !== props.threadKey) {
      settleRubatoColdCacheConfirm(false);
    }
  }, [pending, props.threadKey]);

  useEffect(() => () => {
    if (pendingConfirm !== null && pendingConfirm.threadKey === props.threadKey) {
      settleRubatoColdCacheConfirm(false);
    }
  }, [props.threadKey]);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) settleRubatoColdCacheConfirm(false);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Session expired from cache</AlertDialogTitle>
          <AlertDialogDescription>{pending?.description ?? ""}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button variant="default" data-cold-cache-action="send" onClick={() => settleRubatoColdCacheConfirm(true)}>
            Send
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
