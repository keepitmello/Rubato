// Keep provider account labels outside the provider logo as plain text (displayName, no dark pill),
// keep the model picker rail buttons square, and hide account labels in the thread sidebar.
export const providerBadgeOverlays = [
  'apps/web/src/components/chat/RubatoProviderBadge.tsx',
];

export const providerBadgeEdits = {
  'apps/web/src/components/chat/ProviderInstanceIcon.tsx': [
    [
      'import { ProviderPackageIcon } from "./ProviderPackageIcon";\n',
      'import { RubatoProviderBadge } from "./RubatoProviderBadge";\n',
    ],
    [
      '  badgePlacement?: "overlap" | "corner" | "inline";\n',
      '  badgePlacement?: "overlap" | "corner" | "inline" | "right" | "bottom";\n',
      'replace',
    ],
    [
      '  const badgeContent = props.badgeContent ?? "initials";\n',
      '  const badgeContent = props.badgeContent ?? "initials";\n  const badgePlacement = props.badgePlacement === "bottom" ? "bottom" : "right";\n',
      'replace',
    ],
    [
      '  return (\n    <span\n      className={cn(\n        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",\n        props.className,\n      )}',
      '  const showExternalBadge = !isCustomEndpoint && Boolean(props.showBadge);\n\n  return (\n    <span\n      className={cn(\n        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",\n        props.className,\n        showExternalBadge &&\n          (badgePlacement === "bottom" ? "h-auto max-w-full flex-col gap-0.5" : "h-auto w-auto gap-1"),\n      )}',
      'replace',
    ],
    [
      '      {initialsTab}\n',
      '      {showExternalBadge ? (\n        <RubatoProviderBadge\n          displayName={props.displayName}\n          badgeContent={badgeContent}\n          badgePlacement={badgePlacement}\n          accentColor={accentColor}\n          indicatorBackground={indicatorBackground}\n          badgeClassName={props.badgeClassName}\n        />\n      ) : null}\n',
      'replace',
    ],
    [
      '      {!isCustomEndpoint && props.showBadge && badgeContent === "none" ? (\n',
      '      {(false as boolean) && !isCustomEndpoint && props.showBadge && badgeContent === "none" ? (\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ModelPickerSidebar.tsx': [
    [
      '        showBadge={showInstanceBadge}\n        badgeText={props.badgeText}\n        className="size-6 z-30"\n        iconClassName="size-5"',
      '        showBadge={showInstanceBadge}\n        badgeText={props.badgeText}\n        badgePlacement="bottom"\n        className={cn("z-30", showInstanceBadge ? "w-full px-0.5" : "size-6")}\n        iconClassName={showInstanceBadge ? "size-4" : "size-5"}',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ThreadRelationshipIcon.tsx': [
    [
      '  return (\n    <span className="relative inline-flex h-4 min-w-4 shrink-0 items-center justify-center">',
      '  return (\n    <span\n      className={cn(\n        "relative inline-flex shrink-0 items-center justify-center",\n        showInstanceBadge ? "h-4 w-auto" : "size-4",\n      )}\n    >',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/V2LifecycleRow.tsx': [
    [
      '        "relative inline-flex shrink-0 items-center justify-center",\n        // The inset keeps the logo where a centered 16px icon sits in the 24px timeline column.\n        plain && showBadge ? "h-6 min-w-6 pl-1" : "size-6",\n        !plain && "rounded-full border border-border/70 bg-muted ring-2 ring-background",',
      '        "relative inline-flex shrink-0 items-center justify-center",\n        showBadge ? "h-6 w-auto px-1.5" : "size-6",\n        !plain && "rounded-full border border-border/70 bg-muted ring-2 ring-background",',
      'replace',
    ],
  ],
};
