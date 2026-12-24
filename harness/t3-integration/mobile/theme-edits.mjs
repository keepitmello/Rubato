// The phone's themes: the Rubato library themes the desktop offers (packages/shared
// rubatoThemes.ts through theme-edits.mjs), Nocturne in dark mode by default.
//
// T3's mobile theme tests name T3's palettes (grove, iris, t3-chat), which the Rubato library
// replaced; theme-tests.json moves them onto Rubato's library. Generated with lock-diff.mjs from
// the pin's files and their edited copies.
import { readFileSync } from 'node:fs';

const themeTests = JSON.parse(readFileSync(new URL('./theme-tests.json', import.meta.url), 'utf8'));

export const mobileThemeOverlays = [];

export const mobileThemeEdits = {
  ...themeTests,
  // Themes: the Rubato library themes the desktop offers (packages/shared rubatoThemes.ts,
  // reached through BUILT_IN_THEMES), Nocturne in dark mode by default; T3's standard palette is not offered.
  'packages/shared/src/mobileTheme.ts': [
    ['export const DEFAULT_MOBILE_THEME_ID = MOBILE_DEFAULT_THEME_ID;\n',
      'export const DEFAULT_MOBILE_THEME_ID = MOBILE_DEFAULT_THEME_ID;\n/** Rubato: a fresh install, or a saved theme this build lacks, shows Nocturne, as the desktop does. */\nexport const RUBATO_DEFAULT_MOBILE_THEME_ID = "nocturne" as const;\n/** Rubato: a fresh install, or an invalid saved mode, defaults to dark mode, as the desktop does. */\nexport const RUBATO_DEFAULT_MOBILE_THEME_MODE = "dark" as const;\n', 'replace'],
    ['  { id: DEFAULT_MOBILE_THEME_ID, label: "T3 Code" },\n  { id: "material-you", label: "Material You" },',
      '  // Rubato: no "T3 Code" card; the desktop offers only its library themes.\n  { id: "material-you", label: "Material You" },', 'replace'],
    ['    ? (value as MobileThemeId)\n    : DEFAULT_MOBILE_THEME_ID;',
      '    ? (value as MobileThemeId)\n    : RUBATO_DEFAULT_MOBILE_THEME_ID;', 'replace'],
    ['export function normalizeMobileThemeMode(value: unknown): MobileThemeMode {\n  return value === "light" || value === "dark" || value === "system" ? value : "system";\n}',
      'export function normalizeMobileThemeMode(value: unknown): MobileThemeMode {\n  return value === "light" || value === "dark" || value === "system"\n    ? value\n    : RUBATO_DEFAULT_MOBILE_THEME_MODE;\n}', 'replace'],
    // Rubato: a saved "t3-code" (T3's standard palette, no longer offered) falls back to Nocturne too.
    ['(MOBILE_THEME_IDS as readonly string[]).includes(value)',
      '([...BUILT_IN_THEME_IDS, "material-you"] as readonly string[]).includes(value)', 'replace'],
    ['import {\n  BUILT_IN_THEMES,\n', 'import {\n  BUILT_IN_THEME_IDS,\n  BUILT_IN_THEMES,\n', 'replace'],
    // Rubato: none of the five themes is "t3-chat", so its grouped-card and message-action
    // branches have nothing to match; the other themes take the general branches.
    ['      : themeId === "t3-chat"\n        ? appearance === "light"\n          ? colors.toolbarControl\n          : colors.surface\n        : colors.muted;',
      '      : colors.muted; // Rubato: no t3-chat branch (theme-edits.mjs).', 'replace'],
    ['    themeId === "t3-chat" && appearance === "dark"\n      ? [colors.messageActionForeground, colors.messageAction]\n      : themeId !== DEFAULT_MOBILE_THEME_ID && themeId !== "t3-chat"\n        ? [colors.messageAction, colors.messageActionForeground]\n        : undefined,',
      '    themeId !== DEFAULT_MOBILE_THEME_ID\n      ? [colors.messageAction, colors.messageActionForeground]\n      : undefined,', 'replace'],
  ],
  // Uniwind's generated type list names the themes the phone's CSS defines; Rubato's are its
  // library themes (generated-uniwind-theme-names.json).
  'apps/mobile/uniwind-types.d.ts': [
    ["['light', 'dark', 't3-chat-light', 't3-chat-dark', 'grove-light', 'grove-dark', 'ocean-light', 'ocean-dark', 'ember-light', 'ember-dark', 'iris-light', 'iris-dark']",
      "['light', 'dark', 'ocean-light', 'ocean-dark', 'ink-light', 'ink-dark', 'ocean-reverse-light', 'ocean-reverse-dark', 'nocturne-light', 'nocturne-dark', 'manuscript-light', 'manuscript-dark', 'studio-light', 'studio-dark', 'dusk-light', 'dusk-dark', 'moss-light', 'moss-dark', 'garnet-light', 'garnet-dark']", 'replace'],
  ],
  // Regular-thread typographic hierarchy (B-1): keep user bubbles quiet and distinct from
  // companion rooms, while assistant headings, list markers, and inline code carry theme color.
  'apps/mobile/src/native/SelectableMarkdownText.types.ts': [
    [
      '  readonly strongColor: string;\n  readonly mutedColor: string;\n  readonly linkColor: string;\n  readonly inlineCodeColor: string;\n',
      '  readonly strongColor: string;\n  readonly headingColor?: string;\n  readonly mutedColor: string;\n  readonly listMarkerColor?: string;\n  readonly linkColor: string;\n  readonly inlineCodeColor: string;\n  readonly inlineCodeBackgroundColor?: string;\n',
      'replace',
    ],
  ],
  'apps/mobile/src/native/EnrichedMarkdownText.tsx': [
    [
      '    return {\n      ...body,\n      color: style.strongColor,\n      fontFamily: style.headingFontFamily,\n',
      '    return {\n      ...body,\n      color: style.headingColor ?? style.strongColor,\n      fontFamily: style.headingFontFamily,\n',
      'replace',
    ],
    [
      '    code: {\n      fontFamily: monospace,\n      color: style.inlineCodeColor,\n      backgroundColor: "transparent",\n',
      '    code: {\n      fontFamily: monospace,\n      color: style.inlineCodeColor,\n      backgroundColor: style.inlineCodeBackgroundColor ?? "transparent",\n',
      'replace',
    ],
    [
      '    list: {\n      ...body,\n      bulletColor: style.mutedColor,\n      markerColor: style.mutedColor,\n',
      '    list: {\n      ...body,\n      bulletColor: style.listMarkerColor ?? style.mutedColor,\n      markerColor: style.listMarkerColor ?? style.mutedColor,\n',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    [
      '    assistant: {\n      nativeTextStyle: {\n        color: markdownBodyColor,\n        strongColor: markdownStrongColor,\n        mutedColor: markdownBodyColor,\n        linkColor: markdownLinkColor,\n        inlineCodeColor: markdownInlineCodeText,\n',
      '    assistant: {\n      nativeTextStyle: {\n        color: markdownBodyColor,\n        strongColor: markdownStrongColor,\n        headingColor: markdownLinkColor,\n        mutedColor: markdownBodyColor,\n        listMarkerColor: theme["--color-focus"],\n        linkColor: markdownLinkColor,\n        inlineCodeColor: theme["--color-inline-skill-foreground"],\n        inlineCodeBackgroundColor: theme["--color-inline-skill-background"],\n',
      'replace',
    ],
  ],
  // Idle primary send button wears a soft theme tint instead of flat grey so the composer
  // keeps theme presence before typing begins.
  'apps/mobile/src/components/ComposerToolbar.tsx': [
    [
      '            : props.disabled\n              ? "bg-foreground/12"\n              : "bg-primary",',
      '            : props.disabled\n              ? "bg-primary/20"\n              : "bg-primary",',
      'replace',
    ],
    [
      '        <View\n          className={fadeIcon ? "opacity-38" : undefined}\n          needsOffscreenAlphaCompositing={fadeIcon}\n        >\n          <SymbolView\n            name={props.icon}\n            size={props.size === "large" ? Math.round(20 * scale) : smallIconSize}\n            weight="semibold"\n            tintColorClassName={\n              props.variant === "danger"\n                ? "accent-danger-foreground"\n                : props.disabled\n                  ? "accent-foreground"\n                  : "accent-primary-foreground"\n            }',
      '        <View\n          className={fadeIcon ? "opacity-75" : undefined}\n          needsOffscreenAlphaCompositing={fadeIcon}\n        >\n          <SymbolView\n            name={props.icon}\n            size={props.size === "large" ? Math.round(20 * scale) : smallIconSize}\n            weight="semibold"\n            tintColorClassName={\n              props.variant === "danger"\n                ? "accent-danger-foreground"\n                : props.disabled\n                  ? "accent-primary-text"\n                  : "accent-primary-foreground"\n            }',
      'replace',
    ],
  ],
};
