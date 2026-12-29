import { RUBATO_THEMES } from './overlay/packages/shared/src/rubatoThemes.ts';
import { rubatoAlertPalette } from './overlay/packages/shared/src/rubatoAlertPalette.ts';

// Emit the phone's semantic role pairs into the existing unlayered chat stylesheet.
// The dark roles already clear every dark surface, so only light needs overrides.
function alertRoles(selector, id, mode) {
  const roles = Object.entries(rubatoAlertPalette(id, mode)).map(([kind, colors]) =>
    ['ink', 'mark', 'user-ink', 'user-mark'].map((role, i) =>
      `  --rb-${kind}-${role}: ${colors[i]};`).join('\n')).join('\n');
  return `${selector} {\n${roles}\n}`;
}

const alertTokens = [
  alertRoles(':root', 'nocturne', 'light'),
  alertRoles(':root.dark', 'nocturne', 'dark'),
  ...RUBATO_THEMES.map(({ id }) => alertRoles(`:root:not(.dark)[data-theme-id="${id}"]`, id, 'light')),
].join('\n');

// One import site, before @property (a late @import is ignored). Material must follow polish.
export const indexCssOverlays = [
  'apps/web/src/rubatoPolish.css',
  'apps/web/src/rubatoWindowMaterial.css',
];

// Use the old width presets as the insertion point for the unlayered chat rules:
// they need to follow T3's own defaults, unlike the early imports above.
const widthPresets = `/* Chat width setting. Comfortable keeps the default --chat-content-max-width,
   which sizes the timeline lane, the composer, and ChatCanvas's width probe. */
:root[data-chat-width="wide"] {
  --chat-content-max-width: 72rem;
}

:root[data-chat-width="full"] {
  --chat-content-max-width: 100%;
}
`;

const chatRules = `/* Chat timeline and composer column width. --chat-width-percent comes from the
   Chat width setting (appInit.tsx). The width grows with the window, and the
   fixed part gives a small window a larger share: at 50% a 1472px window gets
   954px and a 2560px one 1280px (chat-width-edits.mjs). Side panels and the
   sidebar leave it alone until the chat column is narrower. No % here:
   nested boxes cap at this value and a % would resolve at each of them.
   This later rule overrides the default set in the first :root block. */
:root {
  --chat-width-percent: 50;
  --chat-content-max-width: calc(var(--chat-width-percent) * (0.6vw + 10.24px));
}

/* Rubato: give regular-thread assistant markdown quiet structural color without
   turning the user bubble into the companion accent bubble (theme-edits.mjs). */
html[data-theme-id]:not([data-theme-id=""]) .chat-markdown:not(.user-message-markdown) :is(h1, h2, h3, h4) {
  color: var(--app-theme-message-action);
}

html[data-theme-id]:not([data-theme-id=""]) .chat-markdown:not(.user-message-markdown) :is(ul, ol) > li::marker {
  color: var(--app-theme-accent);
}

html[data-theme-id]:not([data-theme-id=""]) .chat-markdown:not(.user-message-markdown) :not(pre) > code {
  background: var(--app-theme-accent-surface);
  color: var(--app-theme-accent-surface-foreground);
}

/* Rubato: a reply's own drawing and its coloured words (reply-visuals-edits.mjs). */
.chat-markdown .rubato-svg-figure svg {
  display: block;
  max-width: 100%;
  height: auto;
  color: inherit;
  font-family: inherit;
  overflow: visible;
}

.chat-markdown span[data-tone] {
  font-weight: 600;
}

.chat-markdown span[data-tone="good"] {
  color: var(--success-foreground);
}

.chat-markdown span[data-tone="warn"] {
  color: var(--warning-foreground);
}

.chat-markdown span[data-tone="bad"] {
  color: var(--destructive-foreground);
}
`;

const table = `.chat-markdown table {
  width: 100%;
  border-collapse: collapse;
  overflow-wrap: normal;`;

export const indexCssEdits = {
  'apps/web/src/index.css': [
    ['@import "tailwindcss";\n', `@import "tailwindcss";
@import "./rubatoPolish.css";
@import "./rubatoWindowMaterial.css";
`, 'replace'],
    // Keep T3's table layout and copy menu. Korean wraps between words, not characters.
    [`${table}\n  word-break: normal;`, `${table}\n  word-break: keep-all;`, 'replace'],
    [widthPresets, `${chatRules}\n${alertTokens}\n`, 'replace'],
  ],
};
