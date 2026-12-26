import { cn } from "~/lib/utils";

/** External plain-text display name (or subtle dot) placed beside/below a provider logo. */
export function RubatoProviderBadge(props: {
  readonly displayName: string;
  readonly badgeContent: "initials" | "none";
  readonly badgePlacement: "right" | "bottom";
  readonly accentColor?: string | undefined;
  readonly indicatorBackground: string;
  readonly badgeClassName?: string | undefined;
}) {
  if (props.badgeContent === "initials") {
    return (
      <span
        className={cn(
          "pointer-events-none shrink-0 truncate font-medium leading-none",
          props.badgePlacement === "bottom" ? "max-w-full text-[9px]" : "max-w-20 text-[10px]",
          props.accentColor ? "text-(--provider-accent)" : "text-muted-foreground",
        )}
        aria-hidden
      >
        {props.displayName}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "pointer-events-none inline-flex h-2 min-w-2 shrink-0 items-center justify-center rounded-full border",
        props.accentColor
          ? "bg-(--provider-accent) text-(--provider-accent-foreground)"
          : "bg-card text-muted-foreground",
        props.badgeClassName,
        "static",
      )}
      style={{ borderColor: props.indicatorBackground }}
      aria-hidden
    />
  );
}
