import { msg, useMessages } from "gt-react";
import { Bot, FilePenLine, Globe } from "lucide-react";
import type { KeyboardEvent } from "react";

export interface RubatoSurfaceProps {
  onAddAgents?: (() => void) | undefined;
  agentsAvailable?: boolean | undefined;
  liveAgentCount?: number | undefined;
  onAddBrowserMirror?: (() => void) | undefined;
  browserMirrorAvailable?: boolean | undefined;
}

// Both the empty panel and the + menu use this list, including shortcut and availability.
export function useRubatoSurfaceActions(props: RubatoSurfaceProps, onAddNote: (() => void) | undefined, launcher: boolean) {
  const messages = useMessages();
  return [
    {
      label: msg("Agents"), icon: Bot, shortcut: "A",
      available: props.agentsAvailable === true && !!props.onAddAgents,
      disabledReason: messages(launcher ? msg("Available from a thread.") : msg("Agents are only available from a thread.")),
      onClick: () => props.onAddAgents?.(),
      badgeCount: props.liveAgentCount ?? 0,
    },
    {
      label: msg("Browser Agent"), icon: Globe, shortcut: "G",
      available: props.browserMirrorAvailable === true && !!props.onAddBrowserMirror,
      disabledReason: messages(launcher ? msg("Available from a thread.") : msg("Browser Agent mirror is only available from a thread.")),
      onClick: () => props.onAddBrowserMirror?.(),
    },
    {
      label: msg("Markdown note"), icon: FilePenLine, shortcut: "N",
      available: !!onAddNote,
      disabledReason: messages(launcher ? msg("Available when a project is open.") : msg("Files are only available when a project is open.")),
      onClick: () => onAddNote?.(),
    },
  ] as const;
}

export function LiveAgentBadge({ count }: { count: number }) {
  return count > 0 ? (
    <span aria-hidden className="absolute -top-1.5 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-info px-1 text-3xs font-semibold tabular-nums text-white">
      {count}
    </span>
  ) : null;
}

// Tab or a mouse click can focus a real button. Arrow keys must then move
// focus with the highlight, or Enter still activates the previous row.
export function focusLauncherAction(event: KeyboardEvent<HTMLDivElement>, highlighted: number, direction: 1 | -1) {
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-surface-action]"));
  const focused = buttons.findIndex((button) => button === event.target);
  const start = focused >= 0 ? focused : highlighted;
  const next = start < 0 && direction < 0 ? buttons.length - 1 : (start + direction + buttons.length) % buttons.length;
  buttons[next]?.focus();
  return next;
}
