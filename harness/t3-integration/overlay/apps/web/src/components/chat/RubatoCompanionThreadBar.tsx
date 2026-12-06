import type { EnvironmentId } from "@t3tools/contracts";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { isCompanionThread, useRubatoCompanion, useUiText } from "../../state/rubatoCompanion";
import {
  moveThreadToCompanion,
  promoteCompanionThread,
  useCompanionWorkThreadInfo,
} from "../../state/rubatoSidebarCompanionWork";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export function RubatoCompanionThreadBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const { companions } = useRubatoCompanion();
  const info = useCompanionWorkThreadInfo(props.environmentId, props.threadId);
  const [busy, setBusy] = useState(false);
  const promoteLabel = useUiText("Promote to ordinary threads");
  const moveLabel = useUiText("Move to companion");
  const inOrdinaryLabel = useUiText("In ordinary threads");
  const openedSuffix = useUiText("opened this thread");

  if (isCompanionThread(props.threadId) || !info.isCompanionWork || !info.sessionId) {
    return null;
  }

  const originCompanion =
    companions.find((c) => c.id === info.companionId) ?? companions[0] ?? null;
  const originName = originCompanion?.title ?? "Segno";
  const sessionId = info.sessionId;

  const handlePromote = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await promoteCompanionThread(props.environmentId, sessionId, info.companionId);
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (targetCompanionId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await moveThreadToCompanion(props.environmentId, sessionId, targetCompanionId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-rubato-companion-thread-bar=""
      className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-4 py-1.5 text-xs"
    >
      <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <span
          className={
            info.promoted
              ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
              : "size-1.5 shrink-0 rounded-full bg-primary"
          }
        />
        <span className="truncate">
          {info.promoted ? (
            <>
              <span className="font-medium text-foreground">{inOrdinaryLabel}</span>
              <span className="mx-1.5 text-muted-foreground/60">·</span>
              <span>{originName}</span>
            </>
          ) : (
            <>
              <span className="font-medium text-foreground">{originName}</span> {openedSuffix}
            </>
          )}
        </span>
      </span>

      {info.promoted ? (
        <Menu>
          <MenuTrigger
            render={
              <Button type="button" size="xs" variant="outline" disabled={busy} className="h-6 gap-1 px-2 text-xs">
                <span>{moveLabel}</span>
                <ChevronDownIcon className="size-3 opacity-70" />
              </Button>
            }
          />
          <MenuPopup align="end">
            {companions.map((companion) => (
              <MenuItem
                key={companion.id}
                onClick={() => void handleMove(companion.id)}
                className="flex items-center justify-between gap-3"
              >
                <span>{companion.title ?? companion.id}</span>
                {companion.id === info.companionId ? <CheckIcon className="size-3.5 text-primary" /> : null}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void handlePromote()}
          className="h-6 gap-1 px-2 text-xs"
        >
          <ArrowUpRightIcon className="size-3" />
          <span>{promoteLabel}</span>
        </Button>
      )}
    </div>
  );
}
