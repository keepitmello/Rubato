// Width classes of the *allocated pane*, not the navigation shell. Follow T3 lib/layout's
// width thresholds without turning a short landscape window into a phone-width column.
export const PANE_BREAKPOINTS = { medium: 600, expanded: 720 } as const;

// DESIGN.md §2. Caps include each kind's own content insets. Browse rows run edge to edge
// within their column. Controls over a conversation share its axis and width.
export const MOBILE_COLUMNS = {
  conversation: { maxWidth: 680, inset: 16 },
  coding: { maxWidth: 960, inset: 16 },
  browse: { maxWidth: 840, inset: 0 },
  activity: { maxWidth: 720, inset: 20 },
  summary: { maxWidth: 960, inset: 16 },
  detail: { maxWidth: 720, inset: 16 },
  settings: { maxWidth: 640, inset: 16 },
  control: { maxWidth: 680, inset: 16 },
} as const;
export type MobileColumnKind = keyof typeof MOBILE_COLUMNS;

/** Let Yoga clamp to the parent (including a sheet or sidebar), without a measurement pass. */
export function columnStyle(kind: MobileColumnKind) {
  return { width: "100%", maxWidth: MOBILE_COLUMNS[kind].maxWidth, alignSelf: "center" } as const;
}

type SideInsets = { readonly left: number; readonly right: number };

export function pictureGrid(width: number, gap: number) {
  const usable = Math.max(0, Math.min(width, MOBILE_COLUMNS.browse.maxWidth) - 32);
  const columns = Math.min(6, Math.max(3, Math.floor((usable + gap) / (128 + gap))));
  return { columns, size: Math.max(0, Math.floor((usable - gap * (columns - 1)) / columns)) };
}

/** The mask is centred in the full screen, so reserve the larger inset on both sides. */
export function cropDiameter(width: number, height: number, insets: SideInsets & { top: number; bottom: number }) {
  return Math.max(1, Math.min(width - 48 - 2 * Math.max(insets.left, insets.right),
    height - 2 * Math.max(insets.top + 56, insets.bottom + 72),
    width >= PANE_BREAKPOINTS.medium ? 420 : 360));
}

/** Expanded diagrams scale uniformly to the actual scroll viewport, not the device. */
export function diagramSize(width: number, height: number, ratio: number) {
  const fit = Math.max(0, Math.min(width - 24, (height - 24) / ratio, MOBILE_COLUMNS.summary.maxWidth));
  return { width: fit, height: fit * ratio };
}

/** Pass only unconsumed insets. Top and bottom belong to the floating controls, not the list. */
export function mobileColumn(kind: MobileColumnKind, paneWidth: number, insets: SideInsets) {
  const { maxWidth, inset } = MOBILE_COLUMNS[kind];
  const safeWidth = Math.max(0, paneWidth - insets.left - insets.right);
  const widthClass = safeWidth >= PANE_BREAKPOINTS.expanded ? "expanded"
    : safeWidth >= PANE_BREAKPOINTS.medium ? "medium" : "compact";
  const width = Math.min(safeWidth, maxWidth);
  const gutter = (safeWidth - width) / 2;
  return {
    widthClass, safeWidth, width, gutter, inset,
    left: insets.left + gutter,
    right: insets.right + gutter,
    contentWidth: Math.max(0, width - 2 * inset),
  };
}
