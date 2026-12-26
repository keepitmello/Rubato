// Korean interface, on T3's own i18n (apps/web/src/i18n/, gt-react).
// - T3's Korean catalog loads with Rubato's wording put over it wherever
//   Rubato's dictionary has the same English (packages/shared rubatoWording.ts,
//   which the phone's Korean catalog goes through too).
// - Rubato's own text (overlay components, text its edits add) is written in
//   English and swapped from the same dictionary while the interface is Korean
//   (rubatoI18n.ts); T3's i18n runtime switches it with each language change.
// - Settings search also matches Rubato's titles in Korean.
// - A settings file from before, with Rubato's `uiLanguage: "ko"` and no
//   `language`, opens in Korean (DesktopClientSettings, rubatoUiLanguage.ts).
// - The desktop's own catalog (menus, native dialogs) takes the menu bar's
//   earlier Korean names first, then the dictionary (apps/desktop/src/i18n/rubatoKorean.ts).
// T3's Language row (Settings, Display) replaces Rubato's own row.
// The dictionary is built by i18n/ (README.md there).
export const i18nOverlays = [
  'apps/web/src/rubatoI18n.ts',
  'apps/web/src/rubatoI18n.test.tsx',
  // The dictionary and the catalog wording are shared with the phone.
  'packages/shared/src/rubatoI18n.ko.json',
  'packages/shared/src/rubatoWording.ts',
  'apps/web/src/i18n/rubatoWording.ts',
  'apps/web/src/i18n/rubatoWording.test.ts',
  'apps/web/src/rubatoKorean.browser.test.tsx',
  // Rubato's labels in the native right-click menu (thread folders, Fork thread).
  'apps/web/src/components/sidebar/rubatoContextMenuKorean.test.ts',
  'apps/desktop/src/settings/rubatoUiLanguage.ts',
  'apps/desktop/src/settings/rubatoUiLanguage.test.ts',
  'apps/desktop/src/i18n/rubatoKorean.ts',
  'apps/desktop/src/i18n/rubatoKorean.test.ts',
];

export const i18nEdits = {
  'packages/shared/package.json': [
    ['    "./png": "./src/png.ts",\n',
      '    "./rubatoWording": {\n      "types": "./src/rubatoWording.ts",\n      "import": "./src/rubatoWording.ts"\n    },\n    "./rubatoI18n.ko.json": "./src/rubatoI18n.ko.json",\n'],
  ],
  'apps/web/src/i18n/initializeI18n.ts': [
    ['import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";\n',
      'import { brandRubatoCatalog, loadRubatoKorean } from "./rubatoWording";\n'],
    ['  return module.default;\n',
      '  return locale === "ko" ? loadRubatoKorean(module.default) : brandRubatoCatalog(module.default);\n', 'replace'],
  ],
  'apps/web/src/i18n/messages.ts': [
    ['import type { M, Msg } from "gt-react";\n',
      'import { mSource, type M, type Msg } from "gt-react";\nimport { brandRubatoText } from "./rubatoWording";\n',
      'replace'],
    ['export type MessageResolver = M;\n',
      'export type MessageResolver = M;\nexport const m = ((message, values) => brandRubatoText(mSource(message, values))) as M;\n',
      'replace'],
  ],
  'apps/web/src/i18n/runtime.ts': [
    ['import { onLocaleChange, setLocale } from "gt-react";\n',
      'import { followLocale } from "../rubatoI18n";\n'],
    ['  let next = selection.formattingLocale;\n',
      '  let next = selection.formattingLocale;\n  let activeLocale: string = selection.catalogLocale;\n',
      'replace'],
    ['    await setLocale(DEFAULT_LOCALE);\n    next = undefined;\n',
      '    await setLocale(DEFAULT_LOCALE);\n    activeLocale = DEFAULT_LOCALE;\n    next = undefined;\n',
      'replace'],
    ['  started = true;\n  applyFormatting(next);\n',
      "  // Rubato's own text follows, before main.tsx's first render on a Korean start.\n  await followLocale(activeLocale);\n  if (requested !== selection) return;\n"],
  ],
  'apps/desktop/src/i18n/messages.ts': [
    ['import { initializeGT, setLocale } from "gt-i18n";\n',
      'import { initializeGT, m as gtM, setLocale, type M } from "gt-i18n";\n',
      'replace'],
    ['import * as ElectronApp from "../electron/ElectronApp.ts";\n',
      'import { brandRubatoCatalog, brandRubatoText, loadRubatoKorean } from "./rubatoKorean.ts";\n'],
    ['export { m, onLocaleChange } from "gt-i18n";\n',
      [
        'export { onLocaleChange } from "gt-i18n";',
        'export const m = ((message, values) => brandRubatoText(gtM(message, values))) as M;',
        '',
      ].join('\n'),
      'replace'],
    ['  loadTranslations: async (locale) => (await CATALOGS[locale]!()).default,\n',
      [
        '  loadTranslations: async (locale) => {',
        '    const upstream = (await CATALOGS[locale]!()).default;',
        '    if (locale !== "ko") return brandRubatoCatalog(upstream);',
        '    const branded = brandRubatoCatalog(upstream);',
        '    if (typeof branded !== "object" || branded === null || Array.isArray(branded)) return branded;',
        '    const strings: Record<string, string> = {};',
        '    for (const [key, value] of Object.entries(branded)) {',
        '      if (typeof value === "string") strings[key] = value;',
        '    }',
        '    return { ...branded, ...(await loadRubatoKorean(strings)) };',
        '  },',
        '',
      ].join('\n'),
      'replace'],
  ],
  'apps/desktop/src/settings/DesktopClientSettings.ts': [
    ['import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";\n',
      'import { withRubatoUiLanguageJson } from "./rubatoUiLanguage.ts";\n'],
    ['        onSome: (raw) =>\n          decodeClientSettingsJson(raw).pipe(\n',
      '        onSome: (raw) =>\n          decodeClientSettingsJson(withRubatoUiLanguageJson(raw)).pipe(\n',
      'replace'],
  ],
};
