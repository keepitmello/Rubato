/**
 * An agent's mark in every agent list and card: its model maker's bare logo with the agent's
 * state as a dot on the logo's lower-right corner (rubatoAgentStatus AGENT_STATE_VISUALS), so a
 * row says who is working and how it is going in one place. The sidebar supplies its own
 * fallback for unknown models. The dot's cut-out takes the surface color from --rb-mark-surface, which a
 * surface that is not --card (a popover, the sidebar) sets on itself.
 */
import { BotIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import type { Icon } from "./Icons";
import { modelVendorIcon } from "./chat/rubatoModelIcons";
import { AGENT_STATE_VISUALS, type AgentDisplayState } from "./rubatoAgentStatus";

const MARK_SIZE = {
  sm: "size-3.5",
  md: "size-4",
  lg: "size-[1.125rem]",
} as const;

export type AgentModelMarkSize = keyof typeof MARK_SIZE;

export function AgentModelMark({
  model,
  fallbackIcon: Fallback = BotIcon,
  state,
  dotClassName,
  size = "md",
  className,
}: {
  readonly model: string | null | undefined;
  readonly fallbackIcon?: Icon;
  /** Omit to draw the logo alone (a team strip whose state sits elsewhere). */
  readonly state?: AgentDisplayState | undefined;
  /** A dot of a state outside the agent states (a launched thread waiting on a person). */
  readonly dotClassName?: string | undefined;
  readonly size?: AgentModelMarkSize;
  readonly className?: string;
}) {
  const Icon = modelVendorIcon(model);
  return (
    <span
      aria-hidden
      data-rubato-model-mark={Icon ? "logo" : "generic"}
      data-state={state}
      className={cn("relative inline-flex shrink-0", MARK_SIZE[size], className)}
    >
      {Icon ? (
        <Icon className="size-full text-foreground" />
      ) : (
        <Fallback className="size-full text-muted-foreground" strokeWidth={1.75} />
      )}
      {state || dotClassName ? (
        <span className="absolute -right-[3px] -bottom-[3px] flex rounded-full bg-[var(--rb-mark-surface,var(--card))] p-[1.5px]">
          <span className={cn("size-1.5 rounded-full", dotClassName ?? (state ? AGENT_STATE_VISUALS[state].dotClass : null))} />
        </span>
      ) : null}
    </span>
  );
}
