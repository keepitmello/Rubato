// Render mobile provider account labels as plain text (displayName, no dark pill) beside the logo,
// and hide them in the thread list cards so only the logo shows.
export const mobileProviderBadgeOverlays = [];

export const mobileProviderBadgeEdits = {
  'apps/mobile/src/components/ProviderIcon.tsx': [
    [
      '  readonly surfaceColor?: string;\n}) {',
      '  readonly surfaceColor?: string;\n  readonly badgePlacement?: "right" | "bottom";\n}) {',
      'replace',
    ],
    [
      '  const accentColor = normalizeProviderAccentColor(props.accentColor);\n  return (\n    <View style={{ position: "relative" }}>',
      '  const accentColor = normalizeProviderAccentColor(props.accentColor);\n  const badgePlacement = props.badgePlacement ?? "right";\n  return (\n    <View\n      style={{\n        flexDirection: badgePlacement === "bottom" ? "column" : "row",\n        alignItems: "center",\n        gap: badgePlacement === "bottom" ? 2 : 4,\n      }}\n    >',
      'replace',
    ],
    [
      '      {props.showBadge ? (\n        // An absolute badge alone is capped at icon width and clips initials.\n        <View\n          pointerEvents="none"\n          style={{ position: "absolute", right: -3, bottom: -3, width: 32, alignItems: "flex-end" }}\n        >\n          <View\n            className={cn(!accentColor && "bg-card", !props.surfaceColor && "border-screen")}\n            style={{\n              height: 12,\n              minWidth: 12,\n              paddingHorizontal: 2,\n              borderRadius: 999,\n              borderWidth: 1,\n              ...(props.surfaceColor ? { borderColor: props.surfaceColor } : {}),\n              backgroundColor: accentColor,\n              alignItems: "center",\n              justifyContent: "center",\n            }}\n          >\n            <Text\n              className={accentColor ? undefined : "text-foreground-muted"}\n              style={{\n                fontSize: 7,\n                fontWeight: "600",\n                lineHeight: 9,\n                color: accentColor ? providerAccentForegroundColor(accentColor) : undefined,\n              }}\n            >\n              {providerInstanceInitials(props.displayName)}\n            </Text>\n          </View>\n        </View>\n      ) : null}',
      '      {props.showBadge ? (\n        <Text\n          numberOfLines={1}\n          className={accentColor ? undefined : "text-foreground-muted"}\n          style={{\n            fontSize: 10,\n            fontWeight: "500",\n            lineHeight: 12,\n            maxWidth: 64,\n            color: accentColor,\n          }}\n        >\n          {props.displayName}\n        </Text>\n      ) : null}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/thread-list-v2-items.tsx': [
    [
      '              showBadge={providerInstance.showBadge}\n              surfaceColor={rowAppearance.providerIconSurfaceColor}',
      '              showBadge={false}\n              surfaceColor={rowAppearance.providerIconSurfaceColor}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/thread-subagent-group.tsx': [
    [
      '      accessible={false}\n      className="h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-card"',
      '      accessible={false}\n      className={cn(\n        "h-7 shrink-0 items-center justify-center rounded-full border border-border bg-card",\n        showBadge ? "min-w-7 px-1.5" : "w-7",\n      )}',
      'replace',
    ],
  ],
};
