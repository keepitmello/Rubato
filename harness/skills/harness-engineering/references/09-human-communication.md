# Human cognitive load and reader-facing communication

Agent accuracy, tool efficiency, and token cost measure only half of a harness. The other half is the person who reads the output across dozens of turns a day and makes decisions from it.

## Treat reader cognitive load as a first-class cost

A harness that finishes work cleanly while forcing the user to decode walls of mechanical prose shifts cost from the model to the reader. Separate two kinds of load before changing wording:

- **Extraneous load (cut it):** verbose preamble, internal identifiers, file keys, prior-turn pointers, scattered legends, duplicated prose, and decorative tangents.
- **Intrinsic concepts (preserve them):** the target component, state change, causal link, certainty versus conditionality, and any exception or trade-off that changes the decision.

"Simplify" means lowering extraneous load while keeping those causal invariants intact. Over-correcting into vague paraphrases (for example, blurring "prompt cache invalidation" into "the front part changed so it got slow") feels shorter while leaving the reader with a broken mental model.

## Classify terms instead of using a blanket jargon ban

A blanket rule against technical words collapses three different things into one bucket and causes opposite-bias overcorrection:

| Term kind | Examples | Default handling |
|---|---|---|
| Internal pointers & code names | Function/variable/option names, JSON keys, earlier turn numbers | Omit unless asked or directly edited; describe the behavior instead |
| Harness / workflow jargon | `intent`, `roster`, `evidence`, internal tool names | Translate into the user's everyday words |
| Decision-critical domain concepts | Prompt cache, context window, index, lock | Keep the concept name; add one plain-language line on what it does on first mention, and drop the gloss once the user uses the word |

## Design for mixed prior knowledge, not job titles

Prior knowledge varies by topic, not by whether someone identifies as a developer or non-developer: a developer may be new to payment compliance, and a non-developer may know the business domain deeply. Lengthy elementary walkthroughs actively slow down knowledgeable readers (expertise reversal), while unglossed shorthand blocks newcomers.

- Lead with the answer and any condition that changes the decision; never bury a decision-changing caveat inside a deep layer.
- Keep the exact concept term as a shortcut for knowledgeable readers, paired with a single-line functional gloss on first mention for readers new to that topic.
- Put raw logs, code coordinates, and long comparisons behind collapsible sections or follow-up turns, **and** keep the first visible screen light on its own—folding details does not reduce cognitive load if the visible surface is still dense.

## Use visuals when spatial layout replaces mental calculation

Visuals beat prose when flows, architectures, comparisons, or before-and-after changes are hard to hold in sentences; a single short fact stays prose. Design graphics to be **seen**, not read as text stuffed into boxes:

- **Spatial contiguity:** place brief labels (2–5 words) directly next to the elements they explain instead of separating explanations into a remote legend.
- **Signaling & self-evident cues:** establish one focal anchor through a single distinct feature (area, fill, or one accent color) rather than mixing competing accents or styling every box identically, and pair visual cues (color, dashes, arrows) with text or shape so meaning does not rely on color alone.
- **Takeaway titles & accurate scales:** state the core message in the title rather than a generic topic label; compare exact quantities by position or length on a common baseline (bars starting at zero; area scaled by area, not radius; avoid rainbow scales for continuous values).
- **Segmenting & coherence:** split dense flows into focused views instead of cramming everything into one panel, strip decorative noise, and never copy whole paragraphs into boxed cards.
- **Responsive layout & viewport proportion:** prefer responsive HTML/CSS layouts (`html preview`) when both desktop and mobile need clean framing; when using fixed-ratio vectors (`svg`), size for the narrowest real reading surface (420–480 width, square or portrait) so scaling does not crush text.
- **Interactive over static when dynamics matter:** when outcomes shift nonlinearly with a parameter, toggle, or step sequence, prefer user-controlled sliders, toggles, or step controls inside `html preview` over static pictures or auto-looping animations so the reader can test hypotheses at their own pace.

Polished graphics raise reader confidence faster than they raise actual comprehension. Verify that the diagram exposes the real causal relationship rather than looking tidy while hiding the mechanism.

## Break worker-to-lead style anchoring structurally

Models inherit length, tone, and jargon density from text sitting at the end of their context window. When a worker—subagent, teammate, browser worker, computer-use worker, or external task—returns pages of mechanical prose right before the lead replies to the user, adding "rewrite in plain language" to the lead's prompt rarely holds.

Fix the handoff boundary instead of stacking voice warnings:

- Make every worker's **final turn output itself** a compact fact card: outcome, causal mechanism, decisive checks/sources, open risks or decisions, and paths to separate detail artifacts.
- Move raw logs, file/line inventories, and long comparison tables into separate artifact files only when lengthy (short self-contained work stays in the card with no empty detail file).
- Have the lead read the compact card first and open detail artifacts only when resolving a conflict or verifying raw evidence.

## Grade fidelity and voice separately

When evaluating prompt or handoff changes for human readability, grade four independent dimensions rather than one impressionistic score:

1. **Causal fidelity:** are object, change, mechanism, uncertainty, and decision-changing exceptions preserved?
2. **Mixed-audience comprehension:** can both a topic expert and a topic newcomer answer the next decision question without asking "what does that mean?"
3. **Style contamination:** did worker verbosity, raw English phrasing, or code identifiers leak into the user-facing reply?
4. **First-screen friction:** can a reader who stepped away grasp the answer and visual at a glance on both desktop and mobile?
