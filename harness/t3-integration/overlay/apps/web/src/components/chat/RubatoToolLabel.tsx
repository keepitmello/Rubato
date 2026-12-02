import { splitToolLabelHierarchy } from "./rubatoToolPresentation";

/**
 * Renders a tool row label with two-tone visual hierarchy: quiet verb, crisp primary target
 * (filename or query), and dimmed directory path when present.
 */
export function RubatoToolLabel({ text }: { readonly text: string }) {
  const parts = splitToolLabelHierarchy(text);
  if (parts.verb === undefined && parts.secondary === undefined) {
    return (
      <span className="text-foreground/85 transition-colors group-hover/timeline-row:text-foreground">
        {parts.primary}
      </span>
    );
  }
  return (
    <>
      {parts.verb ? (
        <span className="mr-1.5 text-muted-foreground/75 transition-colors group-hover/timeline-row:text-muted-foreground">
          {parts.verb}
        </span>
      ) : null}
      <span className="font-medium text-foreground/90 transition-colors group-hover/timeline-row:text-foreground">
        {parts.primary}
      </span>
      {parts.secondary ? (
        <span className="ml-1.5 font-mono text-[0.78rem] text-muted-foreground/60 transition-colors group-hover/timeline-row:text-muted-foreground/80">
          {parts.secondary}
        </span>
      ) : null}
    </>
  );
}
