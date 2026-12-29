// Rubato's theme library replaces T3's built-in themes (T3 Chat, Grove, Ocean,
// Ember, Iris) with Ocean, Ink, Ocean Reverse, Nocturne, Manuscript, Studio,
// Dusk, Moss and Garnet. The palettes are one overlay file,
// overlay/packages/shared/src/rubatoThemes.ts; these edits point every list at it.
//
// T3's own palette constants stay defined. Tests and the theme-file defaults
// (getDefaultThemeColors) name them, and replacing their definitions would make
// every pin bump re-match hundreds of lines. Only the lists change: the ids,
// BUILT_IN_THEMES, the settings cards and the boot copy in index.html.
//
// Ocean keeps the id "ocean", so a saved Ocean preference (and the legacy
// "t3-ocean" alias) lands on Rubato's Ocean. A saved T3 Chat, Grove, Ember or
// Iris preference no longer names a theme and falls back to the default look.
//
// Nocturne in dark mode is that default look: T3's standard palette ("T3 Code")
// is not offered. No preference and unknown theme ids default to "dark"
// (useTheme.ts DEFAULT_THEME_SNAPSHOT) and resolve to Nocturne; bare "system",
// "light", and "dark" resolve to Nocturne in the chosen mode, in both the
// runtime (themeIdFromPreference) and the boot copy (index.html). Explicitly
// saved theme and appearance preferences are preserved. Neither the theme cards
// nor the command palette list the standard card. The list order keeps Ocean
// first with Ink right after it.
//
// The boot copy is built from the overlay file here, so the colors the page
// paints before React mounts cannot drift from the runtime palettes.
import { RUBATO_THEMES } from './overlay/packages/shared/src/rubatoThemes.ts';

export const themeOverlays = ['packages/shared/src/rubatoThemes.ts', 'packages/shared/src/rubatoAlertPalette.ts'];

const ids = RUBATO_THEMES.map((theme) => theme.id);

const bootPalette = (colors) => [
  `              background: "${colors.canvas}",`,
  `              foreground: "${colors.text}",`,
  `              accent: "${colors.accent}",`,
  `              chrome: "${colors.chrome}",`,
];
const bootPalettes = [
  '        const BUILT_IN_THEME_PALETTES = {',
  ...RUBATO_THEMES.flatMap((theme) => [
    `          ${JSON.stringify(theme.id)}: {`,
    '            light: {',
    ...bootPalette(theme.appearance === 'light' ? theme.colors : theme.variants.light),
    '            },',
    '            dark: {',
    ...bootPalette(theme.appearance === 'dark' ? theme.colors : theme.variants.dark),
    '            },',
    '          },',
  ]),
  '        };',
  '        // T3\'s built-in palettes, kept unused so this edit stays a rename (theme-edits.mjs).',
  '        const T3_BUILT_IN_THEME_PALETTES = {',
  '          "t3-chat": {',
  '',
].join('\n');

// T3's theme tests name its stock themes as examples of "a built-in theme". The
// behaviors they check (mix halves, legacy aliases, the boot copy) stay; the
// examples become Rubato's: Nocturne as the base theme, Ocean as the other half,
// and "t3-ocean" as the legacy alias that still resolves.
const renameExamples = (text) => text
  .replaceAll('T3_CHAT_THEME', 'BASE_THEME')
  .replaceAll('GROVE_THEME', 'HALF_THEME')
  .replaceAll('"t3-chat"', '"nocturne"')
  .replaceAll('"t3-grove"', '"t3-ocean"');

const BOOT_MIX_TESTS = [
  "  it(\"applies the matching half of an automatic mix to the splash\", () => {",
  "    const storage = {",
  "      [THEME_STORAGE_KEY]: \"t3-chat\",",
  "      [THEME_APPEARANCE_MODE_STORAGE_KEY]: \"system\",",
  "      \"t3code:theme-halves:v1\": JSON.stringify({ dark: GROVE_THEME.id }),",
  "    };",
  "",
  "    const dark = runBootScript({ storage, prefersDark: true });",
  "    expect(dark.isDark).toBe(true);",
  "    expect(dark.themeId).toBe(GROVE_THEME.id);",
  "    expect(dark.bootVariables[\"--boot-background\"]).toBe(",
  "      getThemeColorsForMode(GROVE_THEME, \"dark\")!.canvas,",
  "    );",
  "",
  "    const light = runBootScript({ storage, prefersDark: false });",
  "    expect(light.isDark).toBe(false);",
  "    expect(light.themeId).toBe(\"t3-chat\");",
  "    expect(light.bootVariables[\"--boot-background\"]).toBe(",
  "      getThemeColorsForMode(T3_CHAT_THEME, \"light\")!.canvas,",
  "    );",
  "  });",
  "",
  "  it(\"paints the half's splash when the base theme no longer exists\", () => {",
  "    const boot = runBootScript({",
  "      storage: {",
  "        [THEME_STORAGE_KEY]: \"gone-theme\",",
  "        [THEME_APPEARANCE_MODE_STORAGE_KEY]: \"system\",",
  "        \"t3code:theme-halves:v1\": JSON.stringify({ dark: GROVE_THEME.id }),",
  "      },",
  "      prefersDark: true,",
  "    });",
  "    expect(boot.isDark).toBe(true);",
  "    expect(boot.themeId).toBe(GROVE_THEME.id);",
  "    expect(boot.themeSelected).toBe(\"true\");",
  "    expect(boot.bootVariables[\"--boot-background\"]).toBe(",
  "      getThemeColorsForMode(GROVE_THEME, \"dark\")!.canvas,",
  "    );",
  "  });",
].join('\n');

const LEGACY_PREFERENCE_TESTS = [
  "  it(\"resolves the legacy t3-chat-dark preference to dark T3 Chat\", () => {",
  "    expect(getThemeDefinition(\"t3-chat-dark\")).toBe(T3_CHAT_THEME);",
  "    expect(getThemePreferenceMode(\"t3-chat-dark\")).toBe(\"dark\");",
  "    expect(resolveThemeAppearance(\"t3-chat-dark\", true, false)).toBe(\"dark\");",
  "    expect(resolveDesktopTheme(\"t3-chat-dark\", false)).toBe(\"dark\");",
  "    expect(isKnownThemePreference(\"t3-chat-dark\")).toBe(true);",
  "  });",
  "",
  "  it(\"resolves legacy t3-prefixed ids onto the renamed themes\", () => {",
  "    for (const [legacy, theme] of [",
  "      [\"t3-grove\", GROVE_THEME],",
  "      [\"t3-ocean\", OCEAN_THEME],",
  "      [\"t3-ember\", EMBER_THEME],",
  "      [\"t3-iris\", IRIS_THEME],",
  "    ] as const) {",
  "      expect(getThemeDefinition(legacy)).toBe(theme);",
  "      expect(isKnownThemePreference(legacy)).toBe(true);",
  "      expect(canonicalThemePreference(legacy)).toBe(theme.id);",
  "    }",
  "    // The dark-variant alias keeps its raw form: it still carries a mode hint.",
  "    expect(canonicalThemePreference(\"t3-chat-dark\")).toBe(\"t3-chat-dark\");",
  "    // A stored mix that predates the rename resolves to the new ids.",
  "    expect(parseThemeHalves(JSON.stringify({ light: \"t3-ocean\", dark: \"t3-grove\" }))).toEqual({",
  "      light: OCEAN_THEME.id,",
  "      dark: GROVE_THEME.id,",
  "    });",
  "  });",
  "",
].join('\n');

const PERSISTED_PREFERENCE_TEST = [
  "  it(\"reads the persisted T3 Chat theme preference\", async () => {",
  "    vi.stubGlobal(\"window\", {",
  "      localStorage: createStorage({",
  "        getItem: () => \"t3-chat\",",
  "      }),",
  "    });",
  "",
  "    const { readThemePreference } = await import(\"./useTheme\");",
  "",
  "    expect(readThemePreference()).toBe(\"t3-chat\");",
  "  });",
  "",
].join('\n');

export const themeEdits = {
  'apps/web/src/themePalette.ts': [
    [
      'const OCEAN_THEME_ID = "ocean" as const;\n',
      'const OCEAN_THEME_ID = "ocean" as const;\nconst NOCTURNE_THEME_ID = "nocturne" as const;\n',
      'replace',
    ],
    [
      'function themeIdFromPreference(theme: ThemePreference): string {\n  return normalizeThemeId(theme);\n}\n',
      [
        '// Rubato: Nocturne is the look when no theme is chosen (theme-edits.mjs).',
        'function themeIdFromPreference(theme: ThemePreference): string {',
        '  if (theme === "system" || theme === "light" || theme === "dark") return NOCTURNE_THEME_ID;',
        '  return normalizeThemeId(theme);',
        '}',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  'apps/web/src/hooks/useTheme.ts': [
    [
      'const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {\n  theme: "system",\n  resolvedTheme: "light",\n  systemDark: false,\n  followSystem: true,\n  appearanceMode: "system",\n  themeHalves: null,\n};\n',
      [
        '// Rubato: fresh installs and unknown theme preferences default to Nocturne in dark mode (theme-edits.mjs).',
        'const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {',
        '  theme: "dark",',
        '  resolvedTheme: "dark",',
        '  systemDark: false,',
        '  followSystem: false,',
        '  appearanceMode: "dark",',
        '  themeHalves: null,',
        '};',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  // The theme cards moved out of CommandPalette.tsx into this file.
  'apps/web/src/components/CommandPaletteThemeItems.tsx': [
    [
      '    ...STANDARD_THEME_CARDS.map((card) => ({ ...card, id: null })),\n',
      "    // Rubato: Nocturne stands in for T3's standard look, so it is not offered (theme-edits.mjs).\n",
      'replace',
    ],
  ],
  'packages/shared/src/themePalettes.ts': [
    [
      'export const BUILT_IN_THEME_IDS = ["t3-chat", "grove", "ocean", "ember", "iris"] as const;\n',
      [
        'import { RUBATO_THEMES } from "./rubatoThemes.ts";',
        'export { rubatoAlertPalette, type RubatoAlertKind } from "./rubatoAlertPalette.ts";',
        '',
        '// Rubato\'s themes replace T3\'s built-ins (rubatoThemes.ts). T3\'s palettes below stay',
        '// defined for the code and tests that name them; no list offers them.',
        `export const BUILT_IN_THEME_IDS = [${ids.map((id) => JSON.stringify(id)).join(', ')}] as const;`,
        '',
      ].join('\n'),
      'replace',
    ],
    [
      'export const BUILT_IN_THEMES: ReadonlyArray<ThemeDefinition> = [\n  T3_CHAT_THEME,\n  GROVE_THEME,\n  OCEAN_THEME,\n  EMBER_THEME,\n  IRIS_THEME,\n];\n',
      'export const BUILT_IN_THEMES: ReadonlyArray<ThemeDefinition> = RUBATO_THEMES;\n',
      'replace',
    ],
  ],
  'apps/web/src/components/settings/ThemeSettings.tsx': [
    [
      '  T3_CHAT_THEME,\n  EMBER_THEME,\n  GROVE_THEME,\n  IRIS_THEME,\n  OCEAN_THEME,\n} from "../../themePalette";\n',
      '} from "../../themePalette";\nimport { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";\n',
      'replace',
    ],
    [
      'const MAINTAINER_THEMES: ReadonlyArray<ThemeDefinition> = [\n  T3_CHAT_THEME,\n  GROVE_THEME,\n  OCEAN_THEME,\n  EMBER_THEME,\n  IRIS_THEME,\n];\n',
      '// The theme library offers Rubato\'s themes (theme-edits.mjs).\nconst MAINTAINER_THEMES: ReadonlyArray<ThemeDefinition> = BUILT_IN_THEMES;\n',
      'replace',
    ],
    [
      '      {STANDARD_THEME_CARDS.map((standardTheme) => (\n',
      "      {/* Rubato: Nocturne stands in for T3's standard look, so none is offered (theme-edits.mjs). */}\n"
        + '      {([] as typeof STANDARD_THEME_CARDS).map((standardTheme) => (\n',
      'replace',
    ],
  ],
  'apps/web/index.html': [
    ['        const BUILT_IN_THEME_PALETTES = {\n          "t3-chat": {\n', bootPalettes, 'replace'],
    [
      [
        '          const themeId =',
        '            storedTheme === null ? "" : (LEGACY_THEME_IDS[storedTheme] ?? storedTheme);',
        '          const legacyMode = isLegacyT3ChatDark ? "dark" : null;',
        '          const builtInModes = BUILT_IN_THEME_MODES[themeId] ?? null;',
        '          const customTheme = builtInModes ? null : findCustomTheme(themeId);',
        '          const themeModes =',
        '            builtInModes ??',
        '            (customTheme',
        '              ? ["light", "dark"].filter(',
        '                  (mode) => mode === customTheme.appearance || customTheme.variants?.[mode],',
        '                )',
        '              : null);',
        '          const isKnownTheme =',
        '            storedTheme === "light" ||',
        '            storedTheme === "dark" ||',
        '            storedTheme === "system" ||',
        '            themeModes !== null;',
        '          const theme = isKnownTheme && storedTheme ? storedTheme : "system";',
        '          const isThemed = isKnownTheme && themeModes !== null;',
        '',
      ].join('\n'),
      [
        '          // Rubato: Nocturne in dark mode is the default when no theme is chosen (theme-edits.mjs).',
        '          const rawThemeId =',
        '            storedTheme === null ||',
        '            storedTheme === "system" ||',
        '            storedTheme === "light" ||',
        '            storedTheme === "dark"',
        '              ? "nocturne"',
        '              : (LEGACY_THEME_IDS[storedTheme] ?? storedTheme);',
        '          const legacyMode = isLegacyT3ChatDark ? "dark" : null;',
        '          const rawBuiltInModes = BUILT_IN_THEME_MODES[rawThemeId] ?? null;',
        '          const rawCustomTheme = rawBuiltInModes ? null : findCustomTheme(rawThemeId);',
        '          const rawThemeModes =',
        '            rawBuiltInModes ??',
        '            (rawCustomTheme',
        '              ? ["light", "dark"].filter(',
        '                  (mode) => mode === rawCustomTheme.appearance || rawCustomTheme.variants?.[mode],',
        '                )',
        '              : null);',
        '          const isKnownTheme =',
        '            storedTheme === "light" ||',
        '            storedTheme === "dark" ||',
        '            storedTheme === "system" ||',
        '            rawThemeModes !== null;',
        '          const isBareOrUnknown =',
        '            storedTheme === null ||',
        '            storedTheme === "light" ||',
        '            storedTheme === "dark" ||',
        '            storedTheme === "system" ||',
        '            !isKnownTheme;',
        '          const themeId = isBareOrUnknown ? "nocturne" : rawThemeId;',
        '          const builtInModes = isBareOrUnknown ? BUILT_IN_THEME_MODES.nocturne : rawBuiltInModes;',
        '          const customTheme = isBareOrUnknown ? null : rawCustomTheme;',
        '          const themeModes = isBareOrUnknown ? builtInModes : rawThemeModes;',
        '          const theme = isKnownTheme && storedTheme ? storedTheme : "dark";',
        '          const isThemed = themeModes !== null;',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '          const hasSelection = halfThemeId !== null || (isKnownTheme && storedTheme !== null);\n',
      '          const hasSelection = halfThemeId !== null || isThemed;\n',
      'replace',
    ],
    [
      [
        '        } catch {',
        '          let prefersDark = true;',
        '          try {',
        '            prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;',
        '          } catch {}',
        '          delete document.documentElement.dataset.themeId;',
        '          delete document.documentElement.dataset.themeSelected;',
        '          document.documentElement.classList.toggle("dark", prefersDark);',
        '          const fallbackColor = prefersDark ? DARK_BACKGROUND : LIGHT_BACKGROUND;',
        '          document.documentElement.style.backgroundColor = fallbackColor;',
        '          setThemeColor(fallbackColor);',
        '        }',
        '',
      ].join('\n'),
      [
        '        } catch {',
        '          // Rubato: mirror the runtime Nocturne dark default when storage is unavailable (theme-edits.mjs).',
        '          const splashColors = BUILT_IN_THEME_PALETTES.nocturne.dark;',
        '          document.documentElement.dataset.themeId = "nocturne";',
        '          document.documentElement.dataset.themeSelected = "true";',
        '          document.documentElement.classList.toggle("dark", true);',
        '          document.documentElement.style.backgroundColor = splashColors.chrome;',
        '          for (const [name, value] of Object.entries(splashColors)) {',
        '            document.documentElement.style.setProperty(`--boot-${name}`, value);',
        '          }',
        '          setThemeColor(splashColors.chrome);',
        '        }',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '        const RESERVED_THEME_IDS = [\n          "system",\n          "light",\n          "dark",\n          "t3-chat",\n          "grove",\n          "ocean",\n          "ember",\n          "iris",\n',
      [
        '        const RESERVED_THEME_IDS = [',
        '          "system",',
        '          "light",',
        '          "dark",',
        ...ids.map((id) => `          ${JSON.stringify(id)},`),
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  'apps/web/src/themeBoot.test.ts': [
    ['  resolveThemeAppearance,\n  T3_CHAT_THEME,\n  EMBER_THEME,\n  GROVE_THEME,\n  IRIS_THEME,\n  OCEAN_THEME,\n  THEME_APPEARANCE_MODE_STORAGE_KEY,\n',
      '  resolveThemeAppearance,\n  THEME_APPEARANCE_MODE_STORAGE_KEY,\n', 'replace'],
    [
      '} from "./themePalette";\n',
      [
        '} from "./themePalette";',
        'import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";',
        '',
        '// Rubato\'s themes replace T3\'s built-ins (theme-edits.mjs in the Rubato repo).',
        'const builtInTheme = (id: string) => BUILT_IN_THEMES.find((theme) => theme.id === id)!;',
        'const BASE_THEME = builtInTheme("nocturne");',
        'const HALF_THEME = builtInTheme("ocean");',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '    for (const theme of [T3_CHAT_THEME, GROVE_THEME, OCEAN_THEME, EMBER_THEME, IRIS_THEME]) {\n      expect(theme.appearance).toBe("light");\n',
      '    for (const theme of BUILT_IN_THEMES) {\n      expect(theme.appearance).toBe("light");\n',
      'replace',
    ],
    [
      '      storage: { [THEME_STORAGE_KEY]: "t3-chat", [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "true" },\n',
      '      storage: { [THEME_STORAGE_KEY]: "nocturne", [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "true" },\n',
      'replace',
    ],
    [
      '        [THEME_STORAGE_KEY]: "t3-chat",\n        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "dark",\n',
      '        [THEME_STORAGE_KEY]: "nocturne",\n        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "dark",\n',
      'replace',
    ],
    [
      '    const theme = raw !== null && isKnownThemePreference(raw) ? raw : "system";\n',
      '    const theme = raw !== null && isKnownThemePreference(raw) ? raw : "dark";\n',
      'replace',
    ],
    [
      '    { name: "no stored preference on a dark OS", storage: {}, prefersDark: true },\n',
      [
        '    { name: "no stored preference on a dark OS", storage: {}, prefersDark: true },',
        '    { name: "no stored preference on a light OS", storage: {}, prefersDark: false },',
        '    { name: "saved system appearance on a light OS", storage: { [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system" }, prefersDark: false },',
        '    { name: "saved light appearance on a dark OS", storage: { [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light" }, prefersDark: true },',
        '    { name: "unknown theme falls back to dark on a light OS", storage: { [THEME_STORAGE_KEY]: "gone-theme" }, prefersDark: false },',
        '    { name: "unknown theme keeps explicit light appearance", storage: { [THEME_STORAGE_KEY]: "gone-theme", [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light" }, prefersDark: true },',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '  it.each(parityCases)("matches the runtime appearance: $name", ({ storage, prefersDark }) => {\n',
      [
        '  // Rubato: Nocturne in dark mode is the default when no theme is chosen (theme-edits.mjs).',
        '  it("paints Nocturne dark on a fresh install regardless of OS appearance", () => {',
        '    const nocturneDark = getThemeColorsForMode(BASE_THEME, "dark")!;',
        '    for (const prefersDark of [false, true]) {',
        '      const boot = runBootScript({ storage: {}, prefersDark });',
        '      expect(boot.themeId).toBe("nocturne");',
        '      expect(boot.themeSelected).toBe("true");',
        '      expect(boot.isDark).toBe(true);',
        '      expect(boot.backgroundColor).toBe(nocturneDark.chrome);',
        '      expect(boot.metaContent).toBe(nocturneDark.chrome);',
        '      expect(boot.bootVariables["--boot-background"]).toBe(nocturneDark.canvas);',
        '      expect(boot.bootVariables["--boot-foreground"]).toBe(nocturneDark.text);',
        '      expect(boot.bootVariables["--boot-accent"]).toBe(nocturneDark.accent);',
        '    }',
        '  });',
        '',
        '  it("paints Nocturne in the requested mode for bare and explicit overrides", () => {',
        '    for (const stored of [null, "system", "light", "dark"]) {',
        '      const storage = stored === null ? {} : { [THEME_STORAGE_KEY]: stored };',
        '      expect(runBootScript({ storage, prefersDark: true }).themeId).toBe("nocturne");',
        '    }',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "system" }, prefersDark: false }).isDark).toBe(false);',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "system" }, prefersDark: true }).isDark).toBe(true);',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "light" }, prefersDark: true }).isDark).toBe(false);',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "dark" }, prefersDark: false }).isDark).toBe(true);',
        '    expect(runBootScript({ storage: { [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system" }, prefersDark: false })).toMatchObject({ themeId: "nocturne", isDark: false });',
        '    expect(runBootScript({ storage: { [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light" }, prefersDark: true })).toMatchObject({ themeId: "nocturne", isDark: false });',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "ocean", [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light" }, prefersDark: true })).toMatchObject({ themeId: "ocean", isDark: false });',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "ocean", [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system" }, prefersDark: true })).toMatchObject({ themeId: "ocean", isDark: true });',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "gone-theme" }, prefersDark: false })).toMatchObject({ themeId: "nocturne", isDark: true });',
        '    expect(runBootScript({ storage: { [THEME_STORAGE_KEY]: "gone-theme", [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light" }, prefersDark: true })).toMatchObject({ themeId: "nocturne", isDark: false });',
        '    expect(runBootScript({ storageThrows: true, prefersDark: false })).toMatchObject({ themeId: "nocturne", isDark: true, themeSelected: "true" });',
        '  });',
        '',
        '',
      ].join('\n'),
    ],
  ],
  // vscodeThemeImport.test.ts: upstream's pairing test no longer names a stock theme.
};
