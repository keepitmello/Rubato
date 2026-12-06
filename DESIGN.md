# Rubato UI Design System

Rubato's desktop and mobile surfaces aim for **Apple macOS System Settings / iOS native precision**: quiet geometry, `0.5px` hairlines, a single alignment axis, and crisp typography across all 9 built-in themes × light/dark (18 palettes). Read this file before creating or revising any screen in `harness/t3-integration/overlay/` or `harness/t3-integration/mobile/`.

## Canonical Sources (Do Not Duplicate Values)

- **Color palettes (OKLCH, 9 themes × light/dark)**: `harness/t3-integration/overlay/packages/shared/src/rubatoThemes.ts`
- **Edges, glass, shadows, and settings geometry CSS tokens**: `harness/t3-integration/overlay/apps/web/src/rubatoPolish.css`
- **Shared settings pattern primitives**: `harness/t3-integration/overlay/apps/web/src/components/settings/RubatoSettingsPatterns.tsx`
- **Base UI & settings layout primitives (T3)**: `apps/web/src/components/ui/` (`Button`, `Input`, `Select`, `Switch`, `ToggleGroup`, `Badge`, `Collapsible`) and `apps/web/src/components/settings/` (`SettingsPageContainer`, `SettingsSection`, `SettingsGroup`, `SettingsRow`, `FoldedSettingsSection`)
- **Mobile native overlays (iOS / Android)**: `harness/t3-integration/mobile/`
- **Automated checks**: `harness/t3-integration/test/polish.test.mjs`, `themes.test.mjs`, `gui-style.test.mjs`, `mobile-style.test.mjs`

## 1. Spatial Grid & Geometry (Desktop Settings & Management)

Grounded in macOS 27 `Form.formStyle(.grouped)` measurements with `16px` optical card inset so content clears the `12px` card corner arc and aligns 1:1 with T3's `SettingsRow`.

| Element | Spec | Why |
|---|---|---|
| Unified toolbar | Height `52px`, bottom hairline `0.5px`, title `15px` semibold | Matches macOS unified toolbar and T3's `--workspace-topbar-height` |
| Content outer padding | `20px` top and horizontal (`px-5 pt-5`) | Consistent breathing room around grouped cards |
| Single alignment axis | `16px` inside card (`--rb-card-inset`) | Section title, row text, `0.5px` inset dividers, and footer captions all line up on one vertical line; trailing controls align on `-16px` |
| Grouped card | Radius `12px` (`--rb-radius-card`), `0.5px` hairline border (`--rb-hairline-strong`), top rim (`--rb-rim`), opaque card fill | Opaque reading surfaces; never use `rounded-2xl` (`16px+`) or thick solid borders |
| Row rhythm | Vertical padding `10px` (`--rb-row-pad-y`): single-line `36–40px`, two-line `52px` (`2px` title-to-subtitle gap) | Even density without cramping or loose gaps |
| Vertical section gaps | Section header → card `8–10px`; card → footer `8–10px`; consecutive headerless cards `10px`; section → next section `28–30px` | Clear grouping hierarchy without extra dividers |
| Controls & tags | Buttons / inputs / pop-up selects `6px` (`--rb-radius-control`); segmented outer `7px` / active thumb `5px`; status tags `5px` (`--rb-radius-tag`) | Crisp macOS rectangular rounding; full pills (`999px`) stay restricted to toggle switches (`16px` tall in settings), circular avatars, and window buttons |
| Typography (SF Pro) | Toolbar title `15px` semibold; section header `13px` semibold (outside card); row title & value `13px`; controls `12px`; row subtitle & footer caption `11–12px` | Matches macOS text-style hierarchy; use `tabular-nums` for counts and timestamps |

## 2. Color & Material Discipline

- **Theme roles only**: Paint with CSS role tokens (`--background`, `--card`, `--popover`, `--foreground`, `--muted-foreground`, `--accent`, `--info`, `--success`, `--warning`, `--destructive`, `--rb-hairline*`). Never hardcode Tailwind palette colors (`teal-*`, `violet-*`, `amber-*`, `emerald-*`, `rose-*`, `sky-*`, etc.) or hex/OKLCH literals in components or `rubatoPolish.css` — they break across the 18 theme palettes.
- **Exception (multi-series charts)**: Data-visualization series in analytics views (e.g., `RubatoStatsPage`) may keep distinct chart palettes; surrounding cards, borders, and controls still use theme roles.
- **Warning/error means real risk only**: Reserve `--warning` and `--destructive` for actual failures, conflicts, expired auth, or required permissions — never for unsent drafts, active/running states, or category accents.
- **Glass only on floating layers**: Menus, popovers, dialogs, toasts, and sidebar material may use translucency/blur. Long-reading and settings content stays on opaque surfaces (`--card` / `--background`).

## 3. Components, Hierarchy & What to Avoid

- **Reuse shared primitives first**: Build settings screens from `SettingsPageContainer`, `SettingsSection`, `SettingsGroup`, `SettingsRow`, and `RubatoSettingsPatterns.tsx`:
  - `RubatoPageTabs` — top-level view switching (flush `0.5px` bottom hairline, `2px` foreground active underline, `tabular-nums` counts, right-aligned actions).
  - `RubatoFilterBar` — view filtering and search (`ToggleGroup variant="segmented"` + compact search `Input` with clear button). Never stack rows of outline buttons or pill chips as filters.
  - `RubatoStatusTag` — square `5px` status tag limited to 6 theme-role tones (`neutral`, `outline`, `info`, `success`, `warning`, `error`). Prefer plain right-aligned secondary text, switches, or pop-up menus over piling tags onto rows; when a tag adds clear value, keep it to 1–2 per row.
  - `RubatoInactiveSection` / `RubatoInactiveRow` — collapsible disclosure group for disabled, paused, or empty items using one calm muted row tone (`data-rubato-inactive-row`) instead of scattering arbitrary `opacity-50/60/70` classes.
- **No raw `<select>` or `<details>`**: Always use T3's `Select` and `Collapsible` / `FoldedSettingsSection` / `RubatoInactiveSection` so keyboard navigation, popovers, and theme styling match across light and dark.
- **Leading visuals only when meaningful**: Standard settings and memory rows begin directly with text — do not wrap generic outline icons (`Folder`, `User`, `Sparkles`, `Moon`) in repetitive gray rounded-square boxes, and do not prefix every row title with decorative LED status dots. Place bare brand logos, in their own colors as the model picker shows them, only for distinct external providers/models, or real avatars for companions.
- **Direct copy, single language**: Skip decorative KPI summary strips and chatty explanatory headers when the controls already speak for themselves. Every visible label must follow the active UI language with no Korean/English mixing; mark proper nouns (`Anthropic`, `Claude`, `OAuth`, `AGENTS.md`, etc.) with `translate="no"`.

## 4. Mobile Alignment (Responsive Web & Native iOS/Android)

- **Narrow web viewports**: Keep the same tokens, `5px` tags, and segmented controls; let `RubatoPageTabs` scroll horizontally, wrap `RubatoFilterBar` cleanly, and maintain touch hit targets (`≥ 44px`).
- **Native mobile overlays (`harness/t3-integration/mobile/`)**: Share `rubatoThemes.ts` palettes (never hardcode colors), use the host `MOBILE_SHAPE.group` token (`apps/mobile/src/lib/designTokens.ts` — iOS 26 inset-grouped `24pt` / Android M3 `28dp`) instead of ad hoc `14/16/18/22px` radii, keep `16pt` inset rhythm, `0.5pt` hairlines, restrained status text without badge clutter, and Liquid Glass strictly on floating navigation/composer bars. Native iOS/Android builds run in CI; verify shared logic and overlay edits locally via `harness/t3-integration/test/`.

## 5. Verification Before Finishing UI Work

1. Run `node --test harness/t3-integration/test/polish.test.mjs harness/t3-integration/test/themes.test.mjs harness/t3-integration/test/gui-style.test.mjs harness/t3-integration/test/mobile-style.test.mjs`.
2. For visual desktop changes, verify on the real app (`dev-gui.sh`) across both light and dark themes (at least Ocean Light, Ocean Dark, and one secondary theme such as Dusk Dark), checking single-axis alignment, contrast, and narrow-width responsiveness.
