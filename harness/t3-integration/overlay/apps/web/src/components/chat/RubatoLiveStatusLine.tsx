import { useGT } from "gt-react";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import type { ToolActivityIcon } from "@t3tools/contracts/providerRuntime";
import { workEntryIconName, type WorkEntryIconName } from "@t3tools/client-runtime/work-log/entry-icon";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import { rubatoWorkEntryIconName } from "./rubatoToolPresentation";
import type { TimelineRow } from "./timelineRowContext";
import "./RubatoLiveStatusLine.css";

/** The disclosure belongs to the caller: before the first step there may be nothing to open. */
export function RubatoLiveStatusLine({
  label,
  icon,
  accentIcon = false,
}: {
  label?: string | undefined;
  icon?: ReactNode | undefined;
  accentIcon?: boolean | undefined;
}) {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const text = label || (language === "ko" ? `${uiText("Thinking it over")}…` : "Thinking…");
  // Keep just the outgoing words. Streaming updates with the same label don't restart the wave.
  const [frame, setFrame] = useState({ text, previous: "" });
  if (frame.text !== text) setFrame({ text, previous: frame.text });
  return (
    <span data-rubato-live-status="" translate="no">
      {icon ? (
        <span data-live-icon="" data-accent={accentIcon ? "" : undefined} aria-hidden="true">{icon}</span>
      ) : (
        <span aria-hidden="true"><i /><i /><i /></span>
      )}
      <span data-live-words="">
        {frame.previous ? <span key={`out:${frame.previous}`} aria-hidden="true" data-out={frame.previous} /> : null}
        <span key={text} data-current="">{text}</span>
      </span>
    </span>
  );
}

export function RubatoLiveWorkRow({
  row,
  text,
  serverIcon,
  failed,
  onToggle,
  renderActivity,
}: {
  row: Extract<TimelineRow, { kind: "work-live" }>;
  text: string;
  serverIcon: ToolActivityIcon | undefined;
  failed: boolean;
  onToggle: () => void;
  renderActivity: (props: {
    label: ReactNode;
    iconName?: WorkEntryIconName;
    toolIcon?: ToolActivityIcon | undefined;
    failed?: boolean;
  }) => ReactNode;
}) {
  const gt = useGT();
  const isTool = row.entry.itemType !== "reasoning";
  const toolIcon = row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon;
  const entryIconName = rubatoWorkEntryIconName(row.entry) ?? workEntryIconName(row.entry);
  return (
    <button
      type="button"
      className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      aria-label={failed ? gt`${{ label: text }}, tool call failed` : undefined}
      aria-expanded={row.expanded}
      onClick={onToggle}
    >
      {row.active && !failed ? (
        <RubatoLiveStatusLine
          label={isTool ? text : undefined}
          icon={
            isTool ? (
              <ToolActivityIconView
                icon={toolIcon}
                fallbackName={entryIconName}
                className="block size-4 shrink-0 stroke-2"
                muted
              />
            ) : undefined
          }
        />
      ) : (
        renderActivity({
          label: row.entry.itemType === "reasoning" ? gt`Thought` : text,
          iconName: entryIconName,
          toolIcon,
          failed,
        })
      )}
    </button>
  );
}
