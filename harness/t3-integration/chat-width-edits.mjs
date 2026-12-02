// Chat width as a percentage. T3 offers three presets (Comfortable / Wide / Full)
// whose pixel caps the settings screen never states, so nobody can tell what
// "Wide" means or aim between two of them. The setting is a percentage, 40-100%,
// set with a slider like Glass opacity.
//
// The width grows with the window but not as a plain share of it:
// width = percent x (0.6 x window width + 1024px). A plain share looked right on
// a 4K monitor (window 2560px, 50% = 1280px) and narrow on a laptop (window
// 1472px, 50% = 736px, about 200px empty on each side of an 1150px chat column),
// because a short line reads as narrow however much of the column it fills. The
// fixed part gives a small window a larger share: at 50% the laptop gets 954px
// and the 4K monitor still 1280px. At 100% the width passes the chat column on
// both, so the messages fill it. A fixed pixel cap was tried and rejected: the
// width has to grow with the monitor.
//
// The old `chatWidth` preset is gone. A saved "wide" or "full" is ignored on
// load and the width falls back to the 50% default.
//
// The base is the window (vw), not the chat column. Opening or resizing the right
// panel or the sidebar narrows the column; a share of the column made the
// messages shrink with it while empty margins stayed. When the column gets
// narrower than the width, the column bounds it.
// The value holds no `%` on purpose: the composer stack, shell and form and the
// timeline rows and separator all cap at it one inside the other, and a `%` (or a
// `cqi` inside the shell, itself a container) resolves at each of them again.
export const chatWidthOverlays = [];

const SETTINGS_TEST_NEW = [
  'describe("ClientSettings chat width", () => {',
  '  it("defaults to the shared default width when none is saved", () => {',
  '    expect(decodeClientSettings({}).chatWidthPercent).toBe(DEFAULT_CHAT_WIDTH_PERCENT);',
  '  });',
  '',
  '  it.each([MIN_CHAT_WIDTH_PERCENT, 72, MAX_CHAT_WIDTH_PERCENT])(',
  '    "round-trips a %s percent width",',
  '    (chatWidthPercent) => {',
  '      const settings = decodeClientSettings({ chatWidthPercent });',
  '      expect(encodeClientSettings(settings).chatWidthPercent).toBe(chatWidthPercent);',
  '      expect(decodeClientSettingsPatch({ chatWidthPercent }).chatWidthPercent).toBe(',
  '        chatWidthPercent,',
  '      );',
  '    },',
  '  );',
  '',
  '  it("rejects widths outside the slider range", () => {',
  '    for (const chatWidthPercent of [MIN_CHAT_WIDTH_PERCENT - 1, MAX_CHAT_WIDTH_PERCENT + 1, 50.5]) {',
  '      expect(() => decodeClientSettings({ chatWidthPercent })).toThrow();',
  '      expect(() => decodeClientSettingsPatch({ chatWidthPercent })).toThrow();',
  '    }',
  '  });',
  '',
  '  it("ignores the old preset names saved by earlier versions", () => {',
  '    expect(decodeClientSettings({ chatWidth: "wide" }).chatWidthPercent).toBe(',
  '      DEFAULT_CHAT_WIDTH_PERCENT,',
  '    );',
  '  });',
  '});',
  '',
].join('\n');

const ROW_OLD = [
  '          control={',
  '            <div className="w-full sm:w-40">',
  '              <Select',
  '                value={settings.chatWidth}',
  '                onValueChange={(value) => {',
  '                  if (value === "comfortable" || value === "wide" || value === "full")',
  '                    updateSettings({ chatWidth: value });',
  '                }}',
  '              >',
  '                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Chat width`}>',
  '                  <SelectValue>{m(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>',
  '                </SelectTrigger>',
  '                <SelectPopup align="end" alignItemWithTrigger={false}>',
  '                  <SelectItem value="comfortable">{gt`Comfortable (default)`}</SelectItem>',
  '                  <SelectItem value="wide">{m(CHAT_WIDTH_LABELS.wide)}</SelectItem>',
  '                  <SelectItem value="full">{m(CHAT_WIDTH_LABELS.full)}</SelectItem>',
  '                </SelectPopup>',
  '              </Select>',
  '            </div>',
  '          }',
  '',
].join('\n');

const ROW_NEW = [
  '          control={',
  '            <div className="flex w-full items-center gap-3 sm:w-52">',
  '              <output',
  '                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"',
  '                htmlFor="chat-width"',
  '              >',
  '                {settings.chatWidthPercent}%',
  '              </output>',
  '              <input',
  '                aria-label={gt`Chat width`}',
  '                className="settings-slider min-w-0 flex-1"',
  '                id="chat-width"',
  '                max={MAX_CHAT_WIDTH_PERCENT}',
  '                min={MIN_CHAT_WIDTH_PERCENT}',
  '                onChange={(event) => {',
  '                  const chatWidthPercent = Number(event.currentTarget.value);',
  '                  if (',
  '                    Number.isInteger(chatWidthPercent) &&',
  '                    chatWidthPercent >= MIN_CHAT_WIDTH_PERCENT &&',
  '                    chatWidthPercent <= MAX_CHAT_WIDTH_PERCENT',
  '                  ) {',
  '                    updateSettings({ chatWidthPercent });',
  '                  }',
  '                }}',
  '                step={1}',
  '                style={chatWidthSliderStyle}',
  '                type="range"',
  '                value={settings.chatWidthPercent}',
  '              />',
  '            </div>',
  '          }',
  '',
].join('\n');

export const chatWidthEdits = {
  'packages/contracts/src/settings.ts': [
    [
      'export const ChatWidth = Schema.Literals(["comfortable", "wide", "full"]);\nexport type ChatWidth = typeof ChatWidth.Type;\n',
      [
        '/** Chat width in percent; it scales with the window (index.css --chat-content-max-width). */',
        'export const MIN_CHAT_WIDTH_PERCENT = 40;',
        'export const MAX_CHAT_WIDTH_PERCENT = 100;',
        'export const DEFAULT_CHAT_WIDTH_PERCENT = 50;',
        'export const ChatWidthPercent = Schema.Int.check(',
        '  Schema.isBetween({ minimum: MIN_CHAT_WIDTH_PERCENT, maximum: MAX_CHAT_WIDTH_PERCENT }),',
        ');',
        'export type ChatWidthPercent = typeof ChatWidthPercent.Type;',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '  chatWidth: ChatWidth.pipe(Schema.withDecodingDefault(Effect.succeed("comfortable" as const))),\n',
      '  chatWidthPercent: ChatWidthPercent.pipe(\n    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_WIDTH_PERCENT)),\n  ),\n',
      'replace',
    ],
    ['  chatWidth: Schema.optionalKey(ChatWidth),\n', '  chatWidthPercent: Schema.optionalKey(ChatWidthPercent),\n', 'replace'],
  ],
  'packages/contracts/src/settings.test.ts': [
    [
      '  ClaudeSettings,\n  DEFAULT_SERVER_SETTINGS,\n  globalIdleCompaction,\n  idleCompactionPatch,\n  PROJECT_SCOPED_SERVER_SETTING_KEYS,\n',
      '  ClaudeSettings,\n  DEFAULT_CHAT_WIDTH_PERCENT,\n  DEFAULT_SERVER_SETTINGS,\n  globalIdleCompaction,\n  idleCompactionPatch,\n  MAX_CHAT_WIDTH_PERCENT,\n  MIN_CHAT_WIDTH_PERCENT,\n  PROJECT_SCOPED_SERVER_SETTING_KEYS,\n',
      'replace',
    ],
    // v0.1.11 dropped the preset tests this block replaced, so ours goes before the
    // next Client settings group.
    ['describe("ClientSettings notifications", () => {\n', SETTINGS_TEST_NEW],
  ],
  'apps/web/src/index.css': [
    [
      [
        '/* Chat width setting. Comfortable keeps the default --chat-content-max-width,',
        '   which sizes the timeline lane, the composer, and ChatCanvas\'s width probe. */',
        ':root[data-chat-width="wide"] {',
        '  --chat-content-max-width: 72rem;',
        '}',
        '',
        ':root[data-chat-width="full"] {',
        '  --chat-content-max-width: 100%;',
        '}',
        '',
      ].join('\n'),
      [
        '/* Chat timeline and composer column width. --chat-width-percent comes from the',
        '   Chat width setting (appInit.tsx). The width grows with the window, and the',
        '   fixed part gives a small window a larger share: at 50% a 1472px window gets',
        '   954px and a 2560px one 1280px (chat-width-edits.mjs). Side panels and the',
        '   sidebar leave it alone until the chat column is narrower. No % here:',
        '   nested boxes cap at this value and a % would resolve at each of them.',
        '   This later rule overrides the default set in the first :root block. */',
        ':root {',
        '  --chat-width-percent: 50;',
        '  --chat-content-max-width: calc(var(--chat-width-percent) * (0.6vw + 10.24px));',
        '}',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  // v0.1.11 writes the appearance settings from appInit.tsx, not from a component
  // in the root route.
  'apps/web/src/appInit.tsx': [
    [
      [
        '    if (previous?.chatWidth !== settings.chatWidth) {',
        '      root.dataset.chatWidth = settings.chatWidth;',
        '    }',
        '',
      ].join('\n'),
      [
        '    if (previous?.chatWidthPercent !== settings.chatWidthPercent) {',
        '      root.style.setProperty("--chat-width-percent", String(settings.chatWidthPercent));',
        '    }',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  // The dirty-setting list is computed on every render, so the value only needs an
  // entry where the list is, and the default reset where the settings are reset.
  'apps/web/src/components/settings/SettingsPanels.tsx': [
    [
      '    ...(settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? [gt`Chat width`] : []),\n',
      '    ...(settings.chatWidthPercent !== DEFAULT_UNIFIED_SETTINGS.chatWidthPercent\n      ? [gt`Chat width`]\n      : []),\n',
      'replace',
    ],
    [
      '      chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,\n',
      '      chatWidthPercent: DEFAULT_UNIFIED_SETTINGS.chatWidthPercent,\n',
      'replace',
    ],
  ],
  // v0.1.11 holds the Appearance page, including the chat width row, in its own panel.
  'apps/web/src/components/settings/AppearanceSettingsPanel.tsx': [
    [
      '  DEFAULT_UNIFIED_SETTINGS,\n  type ChatWidth,\n  type HtmlPreviewWidth,\n  type EffortDisplay,\n',
      '  DEFAULT_UNIFIED_SETTINGS,\n  type HtmlPreviewWidth,\n  type EffortDisplay,\n',
      'replace',
    ],
    [
      '  MAX_APPEARANCE_CONTRAST,\n  MAX_GLASS_OPACITY,\n',
      '  MAX_APPEARANCE_CONTRAST,\n  MAX_CHAT_WIDTH_PERCENT,\n  MAX_GLASS_OPACITY,\n',
      'replace',
    ],
    [
      '  MIN_APPEARANCE_CONTRAST,\n  MIN_GLASS_OPACITY,\n',
      '  MIN_APPEARANCE_CONTRAST,\n  MIN_CHAT_WIDTH_PERCENT,\n  MIN_GLASS_OPACITY,\n',
      'replace',
    ],
    [
      'const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {\n  comfortable: msg("Comfortable"),\n  wide: msg("Wide"),\n  full: msg({ context: "chat width" })`Full`,\n};\n\nconst HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string | Msg> = {\n  chat: msg({ context: "HTML preview width" })`Match chat`,\n  wide: CHAT_WIDTH_LABELS.wide,\n  full: CHAT_WIDTH_LABELS.full,\n};',
      '// Chat width is a percentage slider (chat-width-edits.mjs), so it has no labels.\n\nconst HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string | Msg> = {\n  chat: msg({ context: "HTML preview width" })`Match chat`,\n  wide: msg("Wide"),\n  full: msg({ context: "chat width" })`Full`,\n};',
      'replace',
    ],
    [
      '  const appearanceContrastRatio =\n',
      [
        '  const chatWidthRatio =',
        '    (settings.chatWidthPercent - MIN_CHAT_WIDTH_PERCENT) /',
        '    (MAX_CHAT_WIDTH_PERCENT - MIN_CHAT_WIDTH_PERCENT);',
        '  const chatWidthSliderStyle = {',
        '    "--settings-slider-progress": `${chatWidthRatio * 100}%`,',
        '    "--settings-slider-fill-offset": `${0.5 - chatWidthRatio}rem`,',
        '  } as CSSProperties;',
        '',
      ].join('\n'),
    ],
    [
      '            settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (\n              <SettingResetButton\n                ariaLabel={gt`Reset chat width to default`}\n                onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}\n              />',
      '            settings.chatWidthPercent !== DEFAULT_UNIFIED_SETTINGS.chatWidthPercent ? (\n              <SettingResetButton\n                ariaLabel={gt`Reset chat width to default`}\n                onClick={() =>\n                  updateSettings({ chatWidthPercent: DEFAULT_UNIFIED_SETTINGS.chatWidthPercent })\n                }\n              />',
      'replace',
    ],
    [ROW_OLD, ROW_NEW, 'replace'],
    [
      '          description={gt`Set how wide messages and the composer can grow on large screens.`}\n',
      '          description={gt`Set how wide messages and the composer grow. The width scales with the window; smaller windows get a larger share.`}\n',
      'replace',
    ],
  ],
};
