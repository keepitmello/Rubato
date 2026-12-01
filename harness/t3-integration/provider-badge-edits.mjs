// Keep provider account labels outside the provider logo as plain text (displayName, no dark pill),
// keep the model picker rail buttons square, and hide account labels in the thread sidebar.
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
      '  const showExternalBadge = !isCustomEndpoint && Boolean(props.showBadge);\n\n  return (\n    <span\n      className={cn(\n        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",\n        props.className,\n        showExternalBadge &&\n          (badgePlacement === "bottom" ? "h-auto max-w-full flex-col gap-0.5" : "h-auto w-auto gap-1"),\n      )}',
      'replace',
    ],
    [
      '      {isCustomEndpoint ? null : props.showBadge ? (\n        <span\n          className={cn(\n            "pointer-events-none absolute right-0 bottom-0 z-10 flex h-3.5 min-w-3.5 items-center justify-center rounded-full border px-0.5 text-4xs font-semibold leading-none shadow-sm",\n            accentColor\n              ? "bg-(--provider-accent) text-(--provider-accent-foreground)"\n              : "bg-card text-muted-foreground",\n            props.size === "compact" &&\n              "right-[-0.1875rem] bottom-[-0.1875rem] h-3 min-w-3 px-0.5 text-5xs",\n            props.badgeClassName,\n          )}\n          style={{ borderColor: indicatorBackground }}\n          aria-hidden\n        >\n          {badgeContent === "initials" ? providerInstanceInitials(props.displayName) : null}\n        </span>\n      ) : null}',
      '      {showExternalBadge ? (\n        badgeContent === "initials" ? (\n          <span\n            className={cn(\n              "pointer-events-none shrink-0 truncate font-medium leading-none",\n              badgePlacement === "bottom"\n                ? "max-w-full text-[9px]"\n                : "max-w-20 text-[10px]",\n              accentColor ? "text-(--provider-accent)" : "text-muted-foreground",\n            )}\n            aria-hidden\n          >\n            {props.displayName}\n          </span>\n        ) : (\n          <span\n            className={cn(\n              "pointer-events-none inline-flex h-2 min-w-2 shrink-0 items-center justify-center rounded-full border",\n              accentColor\n                ? "bg-(--provider-accent) text-(--provider-accent-foreground)"\n                : "bg-card text-muted-foreground",\n              props.badgeClassName,\n              "static",\n            )}\n            style={{ borderColor: indicatorBackground }}\n            aria-hidden\n          />\n        )\n      ) : null}',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ModelPickerSidebar.tsx': [
    [
      '                  showBadge={showInstanceBadge}\n                  className="size-6 z-30"\n                  iconClassName="size-5"',
      '                  showBadge={showInstanceBadge}\n                  badgePlacement="bottom"\n                  className={cn("z-30", showInstanceBadge ? "w-full px-0.5" : "size-6")}\n                  iconClassName={showInstanceBadge ? "size-4" : "size-5"}',
      'replace',
    ],
  ],
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    [
      '  const showInstanceBadge = shouldShowInstanceBadge(\n    currentEntry,\n    props.providerEntryByInstanceId.values(),\n  );\n',
      '',
      'replace',
    ],
    [
      '      showBadge={showInstanceBadge}\n      size="compact"\n      iconClassName="opacity-60"',
      '      showBadge={false}\n      size="compact"\n      iconClassName="opacity-60"',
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
