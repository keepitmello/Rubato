---
name: visual-delivery
description: "Open before drawing any visual, chart, diagram, illustration, interactive HTML canvas, presentation overlay, or comparison table."
---

# Visual & structured delivery

Aim for **5-second cold comprehension**: a reader who stepped away—and does not remember the thread—should grasp what happened, how each option changes the outcome, and why they are being asked now without asking a follow-up to decode shorthand.

## Earn every visual element

Visual polish lifts reader confidence faster than actual comprehension; real understanding comes from causal clarity, not decoration.

- **Prose first; charts only when layout reveals more than a sentence:** If a few plain lines already make the point clear, keep it in prose. Draw a chart, bar, or diagram only when spatial position, proportion, or topology reveals a pattern, bottleneck, or gap that one sentence does not already make obvious—never to illustrate trivial constant arithmetic (such as two bars showing `1,500` vs. `2,000` for a flat 500 difference).
- **Interactivity only when dynamics change the judgment:** Add sliders, toggles, or step controls only when an outcome shifts nonlinearly, crosses a decision threshold (such as a break-even point or an effective-rate jump), or lets the reader step through distinct scenarios—never to animate a constant offset.
- **Match the structure to the decision:** When the real question is choosing between paths, place Option A and Option B side by side on a common structure (what changes, concrete numbers, cost or risk, next steps) instead of forcing a chart or decorative slider.
- **Context before emphasis and the five decision facts:** Introduce the triggering situation and any unfamiliar term before or beside highlighting a number or button; never compress an option into opaque shorthand. Cut internal IDs, file keys, duplicated prose, and decorative boxes while keeping five facts intact: (1) what is affected, (2) what changes, (3) why it happens, (4) what is certain versus conditional, and (5) any trade-off or exception that could flip the choice.

## Visual craft & register

A graphic should be **seen**, not read as paragraphs stuffed into boxes.

- **Register boundary (all languages):** Keep conversational persona and banter in chat prose (`reply` or lead chat), and use a clear, neutral brief/UI register inside visuals and cards (reserving conversational tone for quoted outbound drafts). Short UI tags (action buttons, column headers, chart axis labels) stay 2–5 words, while every takeaway, summary, list item, and option description uses **natural, complete everyday sentences in the user's language with living subjects and verbs**—never telegraphic shorthand (such as Korean `~됨`/`~중`, dropped subjects/verbs, or stiff English-to-user calques). Always translate internal IDs, code names, and report section labels (such as `A+B1+C` or `Layer B1`) into everyday words that explain what actually happens; keep only decision-critical domain concepts and gloss them in one plain line on first mention.
- **Takeaway titles:** State the conclusion in the header or caption (`"Changing the prefix invalidates the whole cache"`) rather than a generic topic label (`"Cache comparison"`).
- **Direct labeling & redundant cues:** Place brief labels directly next to elements instead of remote legends, with a solid ground halo behind text crossing lines. Pair color with text, shape, or line style so meaning never relies on color (especially red/green) alone.
- **Restrained hierarchy, density cap & honest scales:** Keep surfaces neutral so one focal accent and body text stand out with strong luminance contrast; build hierarchy with spacing, type scale, and `0.5px` dividers rather than left color stripes or heavy boxes. Cap each card at **1 clear takeaway + 2–4 focused sections** and at most **3–4 summary boxes or comparison columns** in a view—never cram 10+ tiny boxes, nested grids, or micro-badges onto one card; group larger item sets into a compact table, clean list, or `<details>` block so the first screen breathes on a phone. Use tabular numerals (`tabular-nums`), compare quantities on aligned zero-based baselines (area by area, not radius; no rainbow scales), pair raw numbers beside multipliers, prefer aligned small multiples over dual axes, and plot verified points only.

## Medium contracts

### Companion overlay (`present`)
Use `present` with lightweight `markdown` by default for routine work completion reports, multi-item summaries, checklists, and metric tables—`present` renders `markdown` safely with the live theme tokens, responsive padding, collapsible `<details><summary>` blocks, and scrollable tables on desktop and phone. Switch to free-form responsive `html` (`grid-template-columns: repeat(auto-fit, minmax(230px, 1fr))` or clean stacked sections) when custom layout, side-by-side decision cards, charts, or interactive controls clarify the situation better than markdown (pass either `markdown` or `html`, not both). Channel cadence, scene-setting `reply`, and `key` reuse live in `companion/delivery.pi.md`.

- **Modal shell & padding:** The app header already renders `title` and the native footer renders `actions`; start the body with the takeaway or visual without repeating the modal title or building HTML confirmation/link buttons. `markdown` handles padding, tokens, and CSP automatically; for custom `html`, the host sets `body { margin: 0 }`, so pad your root wrapper with `var(--gap)`.
- **Live theme tokens (custom `html`):** Inherit the app's color scheme and use its injected CSS variables exclusively (`--bg`, `--paper`, `--ink`, `--muted`, `--line`, `--raised`, `--accent`, `--on-accent`, `--gap`, `--radius`, `--hit`). Do not hardcode fixed palettes or override them with `@media (prefers-color-scheme: dark)`—the host theme can differ from the OS setting.
- **Sandboxed CSP & links:** The view runs with `default-src 'none'`, inline CSS/JS, `data:` media only, and `form-action 'none'`. Never reference external URLs, CDNs, or local file paths inside HTML; HTML controls only explore the view, while confirmed choices and clickable `https://` links belong in native `actions`. Links inside `present` `markdown` render as copyable text (non-clickable under CSP); send local `http://` addresses or clickable dual PC/mobile links in `reply` or as copyable URLs.

### Lead inline visuals (`html preview`, tables, `mermaid`, `svg`, generated images)
Use responsive HTML (`html preview`) by default for comparisons, charts, timelines, architecture, before/after diffs, and interactive explainers that must read cleanly on both desktop and phone; link a standalone `.html` file only for full-page mockups or downloadable prototypes (`core-lead.pi.md`).

- **Inline `html preview`:** Open with ```` ```html preview title="…" ```` (plain ```` ```html ```` renders as code) and keep to 1 visual per reply (at most 2 when truly distinct). Inline all CSS and JS with zero external network requests, and support light and dark cleanly via `:root { color-scheme: light dark; }` and `@media (prefers-color-scheme: dark)` using restrained neutral surfaces and one clear accent.
- **Tables & tone cells:** Keep tables to 3–5 columns with numbers, names, or short phrases only—never full sentences per cell. Mark rating cells with `<span data-tone="good|warn|bad">…</span>` (colored text in tables; `🟢`/`🟡`/`🔴` dots in phone prose and Telegram). Do not duplicate the same rows in both a table and a chart.
- **Themed alerts (`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`):** Use GitHub alert blocks (never raw LaTeX/KaTeX color hacks) to surface decisions, approvals, confirmations, or risks inside multi-item replies and companion chat messages—`WARNING` for decisions/approvals, `IMPORTANT` for key questions/confirmations, `CAUTION` for high-risk warnings, and `NOTE`/`TIP` for concise context or tips. Reserve them for real scan stops so routine prose stays quiet.
- **Flowcharts (`mermaid`) & vectors (`svg`):** Simple box-and-arrow flows use ```` ```mermaid ````. Geometry, coordinate curves, or Telegram photo-friendly graphics use ```` ```svg title="…" ```` with `<svg viewBox="…" xmlns="http://www.w3.org/2000/svg">` on the next line, width `420–480` in square-to-portrait proportions (`440×360`–`440×540`), one element stacked per row, `13–15` font size, `currentColor` strokes/text, and muted fills (`fill-opacity` `0.1–0.18`). Strip `<style>`, `<script>`, `<image>`, `<a>`, `<foreignObject>`, and external URLs; only a single `<svg>` renders. Label rough schematics honestly and link real data.
- **Generated images & hybrid cutaways (`image_create` / `image_edit`):** Keep tables native and keep exact data, quantitative charts, timelines, and software flows in HTML/SVG so numbers stay exact and light/dark responsiveness stays intact. Use `image_create` (following `gpt-image-gen` for prompting) and embed as `![](path)` when illustration explains more than code—natural science, maps, physical scenes, or editorial metaphors—keeping on-image text short and never baking dense prose or exact metrics into raster pixels. For hardware cutaways, assemblies, and labeled anatomy, generate an isolated, text-free cutout with `background: "transparent"`, place it unstretched on a clean HTML canvas with quiet hairline leader lines and unboxed HTML labels in open margins, and deliver the rendered composite image (or standalone HTML) rather than labeling over an opaque raster. For complex flat schematics or taxonomies, you may sketch a quick layout reference with `image_create` and rebuild cleanly in HTML/SVG (omitting the sketch), or render a verified HTML/SVG draft and refine its finish with `image_edit` while keeping every word, unit, arrow, and proportion verbatim (never for quantitative charts).
- **Inspect before shipping:** Open every generated image or HTML+image composite directly before embedding it to verify spelling, leader-dot targets, arrow directions, units, clipping, and exact agreement with your notes and prose. Fix once with `image_edit` (or code edit); if it still drifts, fall back to HTML/SVG or drop the visual.
- **Folding & sources:** Fold long evidence in `<details><summary>…</summary>…</details>` while keeping the visible surface light on its own. Collect source links at the end as `[Site name](URL)`.

## Rendering by client

| Format | macOS app | iPhone app | Telegram |
|---|---|---|---|
| `![](path)` image | Inline image | Inline image | Text (use `attach` for photo) |
| `svg` | Inline, caption, tap to expand | Inline, caption, tap to expand | PNG photo with caption |
| `mermaid` | Diagram | Diagram | Code text |
| `html preview` | Live preview, expand | Live preview, expand | Code text |
| `data-tone` | Colored text | Colored text in tables (`🟢🟡🔴` in prose) | `🟢🟡🔴` dots |
| Alerts (`> [!NOTE\|…]`) | Themed alert block | Themed alert block | Emoji + label |
| Table | Table | 2–4 cols fit; 5+ cols sticky first col + card toggle | One line per row |
| `<details>` | Collapsed | Collapsed | Expanded with `"▸ …"` |
| Links | Link with favicon | Link | Link |
