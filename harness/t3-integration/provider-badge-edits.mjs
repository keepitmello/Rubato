// Keep provider account badges ("MA", "SU", ...) outside the provider logo instead of
// overlaying the bottom-right corner of the glyph. Default placement sits beside the
// logo; narrow vertical rails (ModelPickerSidebar) place it below.
export const providerBadgeOverlays = [];

export const providerBadgeEdits = {
  'apps/web/src/components/chat/ProviderInstanceIcon.tsx': [
    [
      '  showBadge?: boolean;\n  badgeContent?: "initials" | "none";\n',
      '  showBadge?: boolean;\n  badgeContent?: "initials" | "none";\n  badgePlacement?: "right" | "bottom";\n',
      'replace',
    ],
    [
      '  const badgeContent = props.badgeContent ?? "initials";\n',
      '  const badgeContent = props.badgeContent ?? "initials";\n  const badgePlacement = props.badgePlacement ?? "right";\n',
      'replace',
    ],
    [
      '  return (\n    <span\n      className={cn(\n        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",\n        props.className,\n      )}',
      '  const showExternalBadge = !isCustomEndpoint && Boolean(props.showBadge);\n\n  return (\n    <span\n      className={cn(\n        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",\n        props.className,\n        showExternalBadge &&\n          (badgePlacement === "bottom" ? "h-auto w-auto flex-col gap-0.5" : "h-auto w-auto gap-1"),\n      )}',
      'replace',
    ],
    [
      '      {isCustomEndpoint ? null : props.showBadge ? (\n        <span\n          className={cn(\n            "pointer-events-none absolute right-0 bottom-0 z-10 flex h-3.5 min-w-3.5 items-center justify-center rounded-full border px-0.5 text-4xs font-semibold leading-none shadow-sm",\n            accentColor\n              ? "bg-(--provider-accent) text-(--provider-accent-foreground)"\n              : "bg-card text-muted-foreground",\n            props.size === "compact" &&\n              "right-[-0.1875rem] bottom-[-0.1875rem] h-3 min-w-3 px-0.5 text-5xs",\n            props.badgeClassName,\n          )}',
      '      {showExternalBadge ? (\n        <span\n          className={cn(\n            "pointer-events-none inline-flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-full border px-1 text-4xs font-semibold leading-none shadow-sm",\n            accentColor\n              ? "bg-(--provider-accent) text-(--provider-accent-foreground)"\n              : "bg-card text-muted-foreground",\n            props.size === "compact" && "h-3 min-w-3 px-1 text-5xs",\n            props.badgeClassName,\n            "static",\n          )}',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ModelPickerSidebar.tsx': [
    [
      '              <Toolbar.Button\n                className={cn(\n                  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",\n                  isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",\n                )}',
      '              <Toolbar.Button\n                className={cn(\n                  "relative isolate flex w-full cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",\n                  showInstanceBadge ? "py-1" : "aspect-square",\n                  isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",\n                )}',
      'replace',
    ],
    [
      '                  showBadge={showInstanceBadge}\n                  className="size-6 z-30"\n                  iconClassName="size-5"',
      '                  showBadge={showInstanceBadge}\n                  badgePlacement="bottom"\n                  className="size-6 z-30"\n                  iconClassName="size-5"',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ThreadRelationshipIcon.tsx': [
    [
      '  return (\n    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">',
      '  return (\n    <span\n      className={cn(\n        "relative inline-flex shrink-0 items-center justify-center",\n        showInstanceBadge ? "h-4 w-auto" : "size-4",\n      )}\n    >',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/V2LifecycleRow.tsx': [
    [
      '        "relative inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted ring-2 ring-background",\n        className,',
      '        "relative inline-flex shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted ring-2 ring-background",\n        showBadge ? "h-6 w-auto px-1.5" : "size-6",\n        className,',
      'replace',
    ],
  ],
};
