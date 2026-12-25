import { type ReactNode, useState, useSyncExternalStore } from "react";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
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
