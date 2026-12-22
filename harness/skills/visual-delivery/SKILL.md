---
name: visual-delivery
description: "Single source of truth for visual and structured presentation across both lead threads and companions. Open before drawing any visual, chart, diagram, interactive HTML canvas, presentation overlay, or comparison table."
---

# Visual & structured delivery

Use this skill whenever a reply or companion presentation needs a visual, comparison, flow, or interactive explanation. The aim is **5-second cold comprehension**: a reader who stepped away—and does not remember the thread—should grasp what happened, how each option changes the outcome, and why they are being asked now, without asking a follow-up to decode shorthand.

## Comprehension first (before layout or styling)

Visual polish lifts reader confidence faster than actual comprehension; real understanding comes from causal clarity, not decoration.

- **Context before emphasis:** Large numbers, accent fills, and badges only help once the reader knows what they refer to. Introduce the triggering situation and every concept, option, or secondary condition that appears in a visual or action button before—or directly beside—highlighting it. Never compress an option or term into opaque shorthand that drops what it actually does.
- **Preserve the five semantic invariants:** Cut extraneous load (internal IDs, file keys, duplicated prose, decorative boxes), never the five facts that govern a decision: (1) target object, (2) state change, (3) causal link, (4) certainty versus conditionality, and (5) decision-changing trade-offs or exceptions.
- **Show the comparison pair, not a lone answer:** When the point is a gap, change, or choice, place the current state and the proposed state (or Option A vs. Option B) side by side on a common baseline so the difference is visible at a glance rather than calculated in the reader's head.
- **Let prose carry narrative and visuals carry structure:** Do not force every sentence into boxes, chips, or charts. Write the situation and option trade-offs in brief, natural sentences; use diagrams, flows, aligned bars, or interactive controls only where spatial layout actually reduces mental calculation.

## Visual craft (HTML canvases & SVG)

A graphic should be **seen**, not read as paragraphs stuffed into boxes.

- **Takeaway titles:** State the conclusion in the header or caption (`"Changing the prefix invalidates the whole cache"`) rather than a generic topic label (`"Cache comparison"`).
- **Direct labeling & redundant cues:** Place brief labels directly next to elements instead of remote legends. Pair color with text, shape, or line style so meaning never relies on color (especially red/green) alone.
- **Restrained presentation-slide tone:** Keep backgrounds and secondary elements in clean neutral solids so one focal anchor and body text stand out with strong luminance contrast (e.g., dark `#6094e8` with dark ink / light `#2c569e` with white text; secondary status accents `#5ea882`, `#d97c66`, `#d4a253`). Establish hierarchy with spacing, type scale, and `0.5px` dividers rather than left color stripes or heavy dashed boxes.
- **Honest quantitative scales:** Compare quantities by aligned position or zero-based bars on a common scale (scale area by area, not radius; avoid rainbow scales for continuous values).
- **Segmenting & coherence:** Split dense systems into the main picture and focused views rather than cramming everything into one panel. Cut decorative noise; verify causal fidelity before polish.

## Medium selection & technical rules

### Responsive HTML (`html preview` / companion `present`, default)
Use responsive HTML for comparisons, architecture, before/after diffs, timelines, and interactive explainers that must work cleanly on both desktop and phone.
- Use CSS Grid (`grid-template-columns: repeat(auto-fit, minmax(230px, 1fr))`) so desktop shows side-by-side comparison and mobile stacks cleanly.
- Use user-controlled interactivity (chips, sliders, toggles, step buttons) whenever outcomes shift with an input or choice—prefer user-paced controls over auto-looping animation.
- Self-contained only: inline all CSS and JS with zero external CDN or network requests; support light and dark cleanly (`:root { color-scheme: light dark; }` and `@media (prefers-color-scheme: dark)`).
- In `present`, inherit the app's color scheme and use its CSS variables: `--bg`, `--paper`, `--ink`, `--muted`, `--line`, `--raised`, `--accent`, `--on-accent`, `--gap`, `--radius`, `--hit`. HTML controls only explore the visual. Put confirmed answers and HTTPS links in native `actions`.
- For inline lead replies, open the fence with ```` ```html preview title="…" ```` (plain ```` ```html ```` renders as code) and keep to 1 key visual per reply (at most 2 when truly distinct).

### Tables & tone cells
Keep tables to 3–5 columns with numbers, names, or short phrases only—never full sentences per cell. Mark rating cells with `<span data-tone="good|warn|bad">…</span>` (renders as colored text in tables, and `🟢`/`🟡`/`🔴` dots in phone prose and Telegram).

### Flowcharts (`mermaid`) & vectors (`svg`)
- Simple box-and-arrow flows: use ```` ```mermaid ````.
- Geometry, coordinate curves, or Telegram photo-friendly graphics: use ```` ```svg title="…" ```` with `<svg viewBox="…" xmlns="http://www.w3.org/2000/svg">` on the next line, width `420–480` in square-to-portrait proportions (`440×360`–`440×540`), one element stacked per row, `13–15` font size, `currentColor` strokes/text, and muted fills (`fill-opacity` `0.1–0.18`). Strip `<style>`, `<script>`, `<image>`, `<a>`, `<foreignObject>`, and external URLs; only a single `<svg>` renders. Label rough schematics honestly and link real data.

### Folding & sources
Fold long evidence in `<details><summary>…</summary>…</details>` while keeping the initial visible surface light on its own. Collect source links at the end as `[Site name](URL)`.

## Delivery channel: Lead threads vs. Companions

| Surface | Lead threads | Companions (Segno, etc.) |
|---|---|---|
| Short chat / requested status | Normal prose | `reply` bubble (1–2 lines, plain talk—never tables, raw IDs, or long HTML) |
| Dense visuals, comparisons, multi-part decisions | Inline `html preview`, `mermaid`, `svg`, or compact table | Open the situation first in a 1–2 line `reply` bubble, then deliver the free-form HTML in the companion overlay surface (`present` when available, else an attached HTML file via `reply`) so chat stays messenger-clean and the card never lands as a cold question |

- **Register boundary (all languages):** Keep the companion's personal voice, intimacy, and casual register in chat bubbles (`reply`). Inside an opened presentation (`present`) and visual UI controls (headings, labels, option descriptions, buttons), use the active language's clean, neutral brief/UI register—concise noun phrases and scannable statements rather than persona chatter or casual imperative endings—keeping conversational tone only inside quoted outbound reply drafts when shown.

## Rendering by client

| Format | macOS app | iPhone app | Telegram |
|---|---|---|---|
| `svg` | Inline, caption, tap to expand | Inline, caption, tap to expand | PNG photo with caption |
| `mermaid` | Diagram | Diagram | Code text |
| `html preview` | Live preview, expand | Live preview, expand | Code text |
| `data-tone` | Colored text | Colored text in tables (`🟢🟡🔴` in prose) | `🟢🟡🔴` dots |
| Table | Table | 2–4 cols fit; 5+ cols sticky first col + card toggle | One line per row |
| `<details>` | Collapsed | Collapsed | Expanded with `"▸ …"` |
| Links | Link with favicon | Link | Link |
