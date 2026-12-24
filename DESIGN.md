# Rubato UI Design System

People should be able to do everything through their agent, without having to figure out how it works or make routine decisions themselves.

Rubato's desktop and phone apps should feel like native iOS 26 / macOS 26 apps: Liquid Glass on the controls that float, quiet opaque content under them, `0.5px` hairlines, theme-role colour, and type doing most of the hierarchy — across all 9 built-in themes × light/dark (18 palettes). Read this before creating or revising any screen in `harness/t3-integration/overlay/` or `harness/t3-integration/mobile/`.

Apple uses a different layout for each kind of screen — Messages is a stream, Phone Recents a plain chronological list, Photos a grid, Fitness a set of uneven cards, Settings grouped cards. An earlier version of this file described only the Settings grammar, and every new screen came out as grouped cards of icon-title-value rows (user, 2026-12-09: "다 그냥 설정창처럼 되는 건 내가 원한 게 아니어가지고"). So **pick the screen's kind first (section 2), then follow that kind**; the shared foundation (section 1) holds for every kind. Evidence: `rubato-lab/research/2026-12-09-ios26-surface-grammar.md` (Apple HIG and WWDC25 quotes), `2026-12-03-ui-color-aesthetics-and-hierarchy.md`, `2026-12-04-macos-system-settings-metrics.md`.

## Canonical Sources (Do Not Duplicate Values)

- **Color palettes (OKLCH, 9 themes × light/dark)**: `harness/t3-integration/overlay/packages/shared/src/rubatoThemes.ts`
- **Edges, glass, shadows, and settings geometry CSS tokens**: `harness/t3-integration/overlay/apps/web/src/rubatoPolish.css`
- **Shared settings pattern primitives**: `harness/t3-integration/overlay/apps/web/src/components/settings/RubatoSettingsPatterns.tsx`
- **Base UI & settings layout primitives (T3)**: `apps/web/src/components/ui/` (`Button`, `Input`, `Select`, `Switch`, `ToggleGroup`, `Badge`, `Collapsible`) and `apps/web/src/components/settings/` (`SettingsPageContainer`, `SettingsSection`, `SettingsGroup`, `SettingsRow`, `FoldedSettingsSection`)
- **Mobile native overlays (iOS / Android)**: `harness/t3-integration/mobile/` and `harness/t3-integration/overlay/apps/mobile/src/`; the phone's group radius is T3's `MOBILE_SHAPE.group` (`apps/mobile/src/lib/designTokens.ts`)
- **Reference implementations per kind**: named in each part of section 2
- **Automated checks**: `harness/t3-integration/test/polish.test.mjs`, `themes.test.mjs`, `gui-style.test.mjs`, `mobile-style.test.mjs`

## 1. Shared Foundation (Every Kind)

- **Two layers.** The control layer floats and may be glass: navigation and tab bars, toolbars and their button groups, the composer, menus, popovers, dialogs, toasts, partial-height sheets, and on the desktop the sidebar and right-panel frame. The content layer is what people read — messages, logs, lists, cards, code, settings rows — and stays on opaque theme surfaces (`--background`, `--card`; on the phone `bg-sheet`, `--color-grouped-card`). Apple: "Don't use Liquid Glass in the content layer." No glass on glass; one scroll-edge fade per view, and only where something floats over the scroll.
- **Hierarchy comes from type, spacing and order before containers.** A container (card, grouped section, divider) has to mean something the person can name — "these are one setting group", "this is one metric", "this is a thing you can open". When the only reason is "rows look loose", change spacing or type instead.
- **Colour by role only.** Paint with theme roles (`--foreground`, `--muted-foreground`, `--accent`, `--primary`, `--info`, `--success`, `--warning`, `--destructive`, `--rb-hairline*`; on the phone the `--color-*` theme variables). Never hardcode palette classes (`teal-*`, `violet-*`, …) or hex/OKLCH literals in components or `rubatoPolish.css`; they break across the 18 palettes. Multi-series charts (e.g. `RubatoStatsPage`, usage weights) may keep a distinct series palette; everything around them uses roles.
- **Warning and danger mean real risk.** Reserve them for failures, conflicts, expired auth and required permissions — not for drafts, running work or category accents. Running work takes the accent.
- **Edges and corners.** Lines are `0.5px` (`StyleSheet.hairlineWidth` on the phone). Nested shapes are concentric: a child's radius is the parent's radius minus the padding between them. Full capsules belong to glass controls on the phone, switches, avatars and window buttons; desktop controls stay `6px` rounded rectangles (`--rb-radius-control`).
- **Type.** The phone uses iOS text styles at the default size: Large Title 34 bold, Title 1 28, Title 2 22, Title 3 20, Headline 17 semibold, Body 17, Callout 16, Subheadline 15, Footnote 13, Caption 12/11. The desktop uses the macOS scale from 13: toolbar title 15 semibold, body and row titles 13, controls 12, secondary 11–12. Counts, times and durations use `tabular-nums`.
- **Leading visuals only when they identify something.** Avatars for companions, provider/model logos in their own colours, and a plain symbol for the kind of action in an activity log. No generic outline icons in grey rounded boxes, no decorative status dots before titles.
- **Direct copy, one language.** Every label follows the active UI language with no Korean/English mixing; proper nouns (`Anthropic`, `Claude`, `OAuth`, `AGENTS.md`) carry `translate="no"`. No explanatory banner when the controls already say it.

### One subject at a time

- Keep every capability, but hide the mechanics. People should never have to learn storage boundaries, retrieval modes, folder taxonomies or model stages to read a note or change how the app works.
- Organize a workspace around things people already know by name, not a diagram of the internal pipeline. For many subjects, prefer a searchable list beside one selected detail (Notes, Mail) to stacked dashboards or overlapping tabs. At narrow widths, move between the same list and detail with a way back.
- Put controls beside the thing they change. If Settings and a workspace both own a preference, share the live editor in both places; a link is not a substitute. Fold rare options into one quiet disclosure line.
- Make browse rows easy to scan: one useful summary in the interface language, quiet metadata, and tags only for meaningful states. Reveal original text and actions on selection instead of repeating buttons or bilingual paragraphs on every row.

## 2. Pick the Kind

Ask what the person does on the screen. A screen can hold more than one kind (a profile is a detail with a settings group at the bottom); each part follows its own kind.

| What the person does | Kind | Apple reference | Container |
|---|---|---|---|
| Changes values: toggles, picks, types | Settings & forms | Settings | Grouped cards |
| Reads an exchange as it happened | Conversation | Messages | Bubble stream |
| Checks what happened, in order | Activity log | Phone Recents | One plain chronological list |
| Finds one item among many | Browse | Messages list, Photos | Large title, edge-to-edge rows or a grid |
| Sees state at a glance | Summary | Fitness summary | Cards of different sizes |
| Sees everything about one thing | Detail | Contacts | Hero, actions, sections |

### 2.1 Settings & forms

Only where the person changes values. Desktop geometry follows macOS 27 `Form.formStyle(.grouped)` with a `16px` optical inset so text clears the `12px` corner:

| Element | Spec |
|---|---|
| Unified toolbar | `52px` high, `0.5px` bottom hairline, title `15px` semibold |
| Content padding | `20px` top and sides (`px-5 pt-5`) |
| Single alignment axis | `16px` inside the card (`--rb-card-inset`): section title, row text, inset dividers and footer captions share one vertical line; trailing controls end at `-16px` |
| Grouped card | `12px` radius (`--rb-radius-card`), `0.5px` border (`--rb-hairline-strong`), top rim (`--rb-rim`), opaque fill |
| Rows | `10px` vertical padding (`--rb-row-pad-y`): one line `36–40px`, two lines `52px` |
| Vertical gaps | header → card and card → footer `8–10px`; headerless cards `10px`; section → section `28–30px` |
| Controls & tags | buttons, inputs, pop-ups `6px`; segmented outer `7px` / thumb `5px`; status tags `5px` (`--rb-radius-tag`); `16px`-tall switches |

Build these screens from `SettingsPageContainer`, `SettingsSection`, `SettingsGroup`, `SettingsRow` and `RubatoSettingsPatterns.tsx`: `RubatoPageTabs` for top-level views, `RubatoFilterBar` for filtering and search (segmented control + compact search, never rows of pill chips), `RubatoStatusTag` for at most 1–2 square tags per row, `RubatoInactiveSection` / `RubatoInactiveRow` for disabled or paused items instead of ad hoc opacity. Use T3's `Select` and `Collapsible` / `FoldedSettingsSection`, never a raw `<select>` or `<details>`. On the phone: inset-grouped cards at `MOBILE_SHAPE.group` (iOS `24pt`, Android `28dp`), `16pt` inset, `0.5pt` inset dividers, section headers and footers outside the card.

### 2.2 Conversation

Messages are bubbles in a stream — never rows, never cards. Grouping comes from timing: bubbles from one side close in time form a group whose last bubble carries the tail; a long gap or a new day gets a centred time line instead of a time on every bubble. The composer and the header float as glass. Something the person can act on inside the stream (a call, a proposal, a conversation the companion started) is a card, because it is an object, not a line of talk. The work between bubbles is one quiet line that opens to an activity log (2.3). Reference: the phone room (`overlay/apps/mobile/src/features/companions/roomLayout.ts` holds the measures taken from the user's iMessage, `CompanionRoomScreen.tsx`) and the desktop room (`overlay/apps/web/src/components/chat/RubatoSegnoChat.tsx` and `.css`).

### 2.3 Activity log

What an agent or companion did, in order: one plain chronological list on the sheet or canvas, with no card around it and no dividers between rows (user, 2026-12-09: rows boxed by dividers read like a bank statement). Spacing does the grouping: calls in a row sit close together, and each thought or wake opens space above it.

- A row is a plain symbol for the kind of action, then a muted verb with the target in body colour ("읽기 project-ops.md"), an optional muted second line (folder, command), and a trailing duration. The symbol and the duration sit on the title's line so a second line hangs under the words.
- Thoughts run between rows as paragraphs in secondary text colour; what woke the agent is a small section header with its time.
- Running work takes the accent (symbol tint and a spinner); only a failure turns danger, with the word for it. Finished work shows nothing extra.
- Details open in place: input and output in sunken monospace blocks aligned with the row's text.
- The header names the span by its time range and length, once, instead of a clock on every row.

Phone numbers: `20pt` margins, `22pt` symbol column + `14pt` gap, title `15.5/21`, second line `13/17`, `9pt` row padding, `14pt` above a thought, `24pt` above a wake. Reference: `overlay/apps/mobile/src/features/companions/RoomInnerSheet.tsx` and its display rules in `roomInner.ts`; desktop pieces in `overlay/apps/web/src/components/chat/RubatoSegnoInner.tsx`.

### 2.4 Browse

Finding one item among many: companions, threads, projects, memory entries, pictures. A large title, then rows that run edge to edge on the plain background — avatar or logo, name, a one- or two-line preview, trailing time — with dividers inset from the text, not from the screen edge. Visual items (pictures) are a grid. Search, filter and create float in the control layer. Phone: title Large Title 34 bold, `56pt` avatars, name 17 semibold, preview and time 15 muted. Desktop: the same row grammar at the macOS scale inside the content column, `0.5px` inset dividers. Grouped cards are wrong here: a list of companions is not a settings group.

### 2.5 Summary

State at a glance: a session's context, cache and time, usage, what is running. Cards of different sizes, each one value the person checks — the number is the headline (28–34 bold, tabular), its label tinted by role, a small chart or ring when the trend matters. A wide card for the main value, half-width cards for the rest; `MOBILE_SHAPE.group` radius on the phone, `12px` on the desktop, `12px` gaps. Items that belong to the state (running agents) follow as a browse list under a Title 2 header. A card has to carry a value someone actually checks; a strip of numbers added to decorate a settings page is not a summary (rejected; Rubato memory `decisions/gui-design-direction.md`).

### 2.6 Detail

Everything about one thing — a companion, a call, a memory entry. The thing itself leads: avatar or artwork and its name large and centred (avatar `104pt`, name Title 1 bold on the phone), one line of what it is, then its primary actions as a row of equal buttons on the content layer (not glass). Content follows as titled sections of plain text or lists. Attributes the person can change (model, notifications) are one settings group at the bottom, following 2.1 — that group is correct here, the rest of the page is not grouped cards.

### 2.7 The control layer

Glass surfaces float over content and never hold long reading. On the phone: `44pt` circular glass header buttons, the room's name pill, a floating tab bar, the composer, and sheets — a partial-height sheet is glass, a full-height sheet is opaque. On the desktop: the sidebar and right-panel frame (material per `overlay/packages/contracts/src/rubatoWindowMaterial.ts`), toolbar button groups (`6px` rectangles, borderless icons), menus, popovers, dialogs and toasts. Related actions share one group; the primary action stands apart. A floating panel never covers the chat; when there is no room beside it, it is not shown. Text inside floating panels is the app's size, not smaller.

## 3. Verification Before Finishing UI Work

1. Name each new or changed screen's kind (section 2) and compare it with that kind's Apple reference and Rubato reference implementation.
2. Run `node --test harness/t3-integration/test/polish.test.mjs harness/t3-integration/test/themes.test.mjs harness/t3-integration/test/gui-style.test.mjs harness/t3-integration/test/mobile-style.test.mjs`.
3. Desktop: check the real app (`dev-gui.sh`) in light and dark — at least Ocean Light, Ocean Dark and one more theme such as Dusk Dark — for alignment, contrast and narrow widths.
4. Phone: native builds run in CI. Check shared logic and overlay edits with `bash harness/t3-integration/with-test-tree.sh -- <command>` (mobile unit tests and `pnpm run typecheck` in `apps/mobile`); when the look is still open, show a rendered mockup in light and dark before editing.
