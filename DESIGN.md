# Rubato UI Design System

People should be able to do everything through their agent, without having to figure out how it works or make routine decisions themselves.

Rubato's desktop and phone apps should feel like native macOS 26 / iOS 26 apps: calm, legible, and directly manipulable across all 9 built-in themes × light/dark (18 palettes). Surfaces should make state obvious and let people act directly on what they care about—without learning internal storage, pipeline, or routing mechanics, and without wading through stiff settings forms when a visual or spatial view fits the task.

Read this before creating or revising any screen in `harness/t3-integration/overlay/` or `harness/t3-integration/mobile/`. This file states the goal, the invariants that must hold, and which surface fits which user task; exact spacing, radii, and palette tokens live in code (section 3), and layout/interaction choices inside those boundaries stay open to the designer.

## 1. Hard Invariants (Every Screen)

- **Two layers (Liquid Glass vs. opaque content).** Floating controls may use Liquid Glass—navigation/tab bars, toolbars, composers, menus, popovers, dialogs, toasts, partial-height sheets, and desktop sidebar/panel frames. Readable content—messages, logs, lists, cards, code, settings, diagrams—stays on opaque theme surfaces (`--background`, `--card`; on phone `bg-sheet`, `--color-grouped-card`). Never stack glass on glass; keep at most one scroll-edge fade where controls float over scroll. A floating panel never covers the chat (hide it when there is no room beside it) and keeps full app-size text.
- **Theme-role colour only.** Paint exclusively with semantic theme tokens (`--foreground`, `--muted-foreground`, `--accent`, `--primary`, `--info`, `--success`, `--warning`, `--destructive`, `--rb-hairline*`; on phone `--color-*`). Never hardcode Tailwind palette colours (`teal-*`, `violet-*`, …) or raw hex/OKLCH literals—they break across the 18 palettes. Exceptions: genuine multi-series charts (e.g. `RubatoStatsPage`) and authentic provider/model brand marks.
- **Risk colour means real risk.** Reserve warning/destructive tokens for failures, conflicts, expired auth, and required permissions—never for drafts, categories, or active work (running work uses the accent).
- **Hierarchy before boxes.** Establish hierarchy with typography, spacing, and order before adding cards or dividers. A container must name a real boundary the person recognizes; never wrap rows in boxes merely to fill space. Use `0.5px` hairlines (`StyleSheet.hairlineWidth` on phone), concentric corner radii, native platform type scales, and `tabular-nums` for numbers/durations. Full capsules belong to phone glass controls, switches, avatars, and window buttons; desktop controls and tags stay subtly rounded (`--rb-radius-control`, `--rb-radius-tag`).
- **Quiet by default; reveal only real actions.** Show live state calmly without repeating identical action buttons or status phrases across every row or column. Surface secondary controls only where the person acts (hover, selection, or one clear entry point), and include only capabilities that actually work in the app.
- **Meaningful visuals, zero filler.** Use illustrations, device/object depictions, avatars, or brand logos when they make state or identity immediately scannable. Never add generic outline icons in grey boxes, decorative status dots, or unactionable KPI strips just to decorate a page.
- **Direct copy, hidden mechanics, one language.** Follow the active UI language without mixing Korean and English (tag proper nouns with `translate="no"`). Hide storage boundaries, retrieval modes, and internal pipelines. Put live controls beside the thing they change—if both Settings and a workspace own a preference, share the live editor rather than dropping in a redirect link—and skip explanatory banners when the interface already speaks for itself.
- **Shared primitives over raw HTML.** Build desktop views from T3's `ui/` and `settings/` primitives (`Select`, `Collapsible`, `FoldedSettingsSection`, `SettingsPageContainer`, `SettingsSection`, `SettingsGroup`, `SettingsRow`) and `RubatoSettingsPatterns.tsx` (`RubatoPageTabs`, `RubatoFilterBar`, `RubatoStatusTag`, `RubatoInactiveSection`/`RubatoInactiveRow`). Never use raw `<select>`, raw `<details>`, or ad-hoc pill status tags.
- **Responsive geometry, one source of truth.** Desktop panes sharing width with a sidebar or right panel switch columns on their own container width (`@container`), never viewport width; hover previews and tooltips clamp inside the viewport; scaled rails keep navigation reachable in short windows; and inline frames ignore measurements from separate expanded modals. Phone layouts share one source of truth for weighted usage columns and keyboard-resized anchors (floating controls ride above the keyboard, global pills clear top headers and bottom docks), use growth-friendly `minHeight`/wrapping instead of rigid heights or widths that clip at large `fontScale` or `320–375 pt` widths, and keep every interactive target at least `44 × 44 pt`.

## 2. Match the Surface to What the Person Does

Choose the surface by the user's task, not by which route the screen lives under. A single page can combine kinds (for example, a visual topology above a compact value group); each part follows the kind that serves its job best.

| What the person does | Surface kind | Apple reference | Core standard | Reference in Rubato |
|---|---|---|---|---|
| Sees or edits **relationships, topology, placement, or live look** (machines & projects, model routing, channels, layout preview) | **Spatial & visual setup** | macOS Displays arrangement, Home / Find My | Show the real objects and their live links in space so the person understands state in one glance and acts directly on them—instead of burying structure inside grouped text rows. | `EnvironmentsMap.tsx`, `RubatoConnectionsAndDevicesPage.tsx` |
| Changes **plain scalar values** (toggles, keys, ports, single picks) | **Value settings & forms** | macOS / iOS Settings | Calm grouped cards aligned on one optical axis (`--rb-card-inset`); fold rare options behind a quiet disclosure. Use only where values are genuinely flat—never as the default for relational or browsable pages. | `RubatoSettingsPatterns.tsx`, `RubatoCompanionSettings.tsx` |
| Reads or joins an exchange | **Conversation** | Messages | Time-grouped bubble stream with floating glass header/composer; actionable items (calls, proposals) appear as object cards, and agent work collapses into one quiet line opening an activity log. | `RubatoSegnoChat.tsx`, `CompanionRoomScreen.tsx`, `roomLayout.ts` |
| Checks what an agent did, in order | **Activity log** | Phone Recents | Plain chronological list grouped by spacing—no card frames or dividers between rows. Quiet action symbol, target in body colour, trailing duration, expandable monospace details in place. | `RubatoSegnoInner.tsx`, `RoomInnerSheet.tsx`, `roomInner.ts` |
| Finds or manages items in a collection | **Browse** | Messages list, Photos | Edge-to-edge rows with inset hairlines (or a grid for visual media) on the plain background, with search/filter/create in the control layer—not boxed as settings cards. | `RubatoMemoryParts.tsx` |
| Checks live metrics or status at a glance | **Summary** | Fitness Summary | Uneven cards where each card carries one number or trend the person actually checks, paired with a browse list for underlying active items. | `RubatoStatsPage`, `RubatoMemoryParts.tsx` |
| Inspects one subject in depth | **Detail** | Contacts | Subject hero (avatar/artwork + title) and primary actions lead; structured content follows; editable attributes sit in one compact settings group at the bottom. | `RubatoMemorySettings.tsx`, `RubatoMemoryParts.tsx` |

## 3. Canonical Sources (Single Home — Do Not Duplicate Values Here)

- **Theme palettes (18 OKLCH palettes):** `harness/t3-integration/overlay/packages/shared/src/rubatoThemes.ts`
- **Desktop geometry, glass, hairlines, and surfaces:** `harness/t3-integration/overlay/apps/web/src/rubatoPolish.css`
- **Shared desktop settings patterns:** `harness/t3-integration/overlay/apps/web/src/components/settings/RubatoSettingsPatterns.tsx`
- **Desktop window material contract:** `harness/t3-integration/overlay/packages/contracts/src/rubatoWindowMaterial.ts`
- **Phone tokens & group radius (`MOBILE_SHAPE.group`):** `harness/t3-integration/mobile/` and `apps/mobile/src/lib/designTokens.ts`
- **UI copy glossary & tone rules:** `harness/t3-integration/i18n/glossary.md`, `harness/t3-integration/i18n/prompt.md`
- **Automated style guards:** `harness/t3-integration/test/polish.test.mjs`, `themes.test.mjs`, `gui-style.test.mjs`, `mobile-style.test.mjs`

## 4. Verification Before Finishing UI Work

1. **Visual mockup first when layout or look is open:** show rendered Light and Dark previews before editing production overlays.
2. **Run all style & theme guards:**
   ```bash
   node --test harness/t3-integration/test/polish.test.mjs harness/t3-integration/test/themes.test.mjs harness/t3-integration/test/gui-style.test.mjs harness/t3-integration/test/mobile-style.test.mjs
   ```
3. **Inspect real renders across themes and widths:**
   - Desktop: verify Light, Dark, and a third theme (e.g. Ocean Light, Ocean Dark, Dusk Dark) across narrow/short/zoomed viewports (`960×540`, `768–1024px`, split right panel).
   - Phone: verify `320–375 pt` widths, landscape heights, and large `fontScale` (`>= 1.5x`), and run mobile unit tests plus `effect-tsgo tsrs --noEmit` in `apps/mobile` via `bash harness/t3-integration/with-test-tree.sh -- <command>`.
