---
name: gpt-image-gen
description: Read before creating or editing images with image_create or image_edit — covers model choice (GPT-Image-2.6 default vs Nano Banana 3), 4K/8K sizing, prompt structure, edit chains, and safety fallbacks.
---

# Image Generation (GPT-Image-2.6 & Nano Banana 3)

How to write image prompts that come back right the first time, and how to fix them fast when they don't. Read this before your first image call.

## Which tool and model

Both `image_create` and `image_edit` support two model families via the `model` parameter and send your prompt unchanged (no hidden rewriter):

- **`model: "gpt"` (default)**: Uses **GPT-Image-2.6** (`gpt-image-2.6-flare` for create, `gpt-image-2.6-sunburst` for edit) through the OpenAI Platform API whenever an OpenAI API key is configured. Supports custom resolutions up to **4K (`3840x2160`)**, `quality` up to `xhigh`/`max`, `complexity` (`low`/`medium`/`high`), native transparent PNGs, and `moderation: "low"` by default. If no OpenAI API key is configured (or API credits are exhausted), `model: "gpt"` automatically falls back to the user's ChatGPT Codex login (which caps size/quality at backend defaults). You can also request an explicit model ID (`gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`).
- **`model: "nano-banana-3"`** (or `gemini-nano-banana-3`): Uses **Gemini Nano Banana 3** through the Gemini API (`v1beta/interactions`). Supports **`1K`, `2K` (default), `4K`, and `8K`** output via `size`, explicit `aspect_ratio` (`1:1`, `3:2`, `16:9`, `9:16`, etc.), native alpha transparency (`background: "transparent"`), visual thinking (`complexity` → `minimal`/`medium`/`high`), and Google Search grounding. Strong choice for 8K renders, real-world references, or when the user explicitly asks for Nano Banana.

- `image_create` makes a new image from text.
- `image_edit` changes an image. Pass `images` to edit or reference specific files. Omit `images` to keep editing the last image made in this session; the earlier requests of that chain ride along so the edit keeps their intent.

Pass `background: "transparent"` on either tool when you need a native RGBA PNG cutout with no backdrop (hardware cutaways, isolated objects, icons that must sit cleanly on both light and dark canvases), and describe an isolated subject with crisp silhouette edges, zero text, and no floor shadow.

A chain restarts whenever `image_create` runs or `image_edit` gets explicit `images`.

### Credentials

- Configure keys and the default model in **Settings › Models › Image generation**, or programmatically via `rubato_control` (`domain: "images"`, `operation: "save"` with `$env` / `$file` secret references).
- **OpenAI API (GPT-Image-2.6, 4K, `moderation: "low"` default)**: Automatically reuses keys saved in Image settings, `auth.json` (`openai`), Voice settings, Memory settings, or `OPENAI_API_KEY`. Without an OpenAI API key, `model: "gpt"` falls back to the ChatGPT Codex OAuth login (`/login` → OpenAI).
- **Gemini API (Nano Banana 3, 1K–8K, safety filters `off` by default)**: Uses keys saved in Image settings, `auth.json` (`google`), or `GEMINI_API_KEY`. Saving via Settings or `rubato_control` works across all threads including Antigravity (AGY) sessions without affecting the AGY subscription login.

## Prompt crafting

This section is the core of the skill. gpt-image models reward detail, and the single most common failure mode is a one-line prompt.

Build each prompt from six parts, in this order:

1. Subject. Who or what, with concrete physical detail. "A middle-aged baker with flour on her forearms and a gray-streaked braid" beats "a baker".
2. Medium and style. One style, stated plainly: "35mm film photograph", "watercolor illustration", "flat vector poster". Pick one lane.
3. Composition and camera. Framing, angle, focal length or its visual equivalent. "Eye-level medium close-up, shallow depth of field, subject left of center".
4. Lighting and color. Direction, quality, palette. "Soft window light from the left, warm amber tones against deep shadow".
5. Mood. The emotional register: quiet, tense, celebratory, clinical.
6. Background. What sits behind the subject, and how much of it is in focus.

A good prompt reads as a short paragraph, not a list and not a lone sentence. If your prompt fits on one line, it is under-specified, and the model will fill the gaps with whatever it likes.

### Rendering text in the image

When the image must contain readable text (a sign, a label, a headline), put the exact string in double quotes and state the font style and placement:

A weathered wooden sign above the door reads "OPEN TIL LATE" in hand-painted white serif letters, centered, slightly faded.

Keep on-image text short. Long passages smear. If the layout matters, say where each string sits.

Small numbers, prices, scores and dense multilingual text still waver. When they must be exact, generate the image without them and overlay the text afterwards.

### Anti-patterns

- Contradictory instructions. "Photorealistic watercolor" or "minimalist scene packed with detail" forces the model to average two opposing goals, and you get neither.
- Element overcrowding. Every named object competes for pixels and attention. Past roughly five or six distinct elements, small ones get dropped or mangled. Cut before you add.
- Style-list collisions. "In the style of anime, oil painting, and pixel art" is three prompts in a trench coat. Choose one style per image and generate variants separately.

## Editing

Every edit redraws the whole image. "Keep everything else identical" is a request, not a constraint, so camera angle, color and small details can drift.

- Change one or two things per call. Several removals in one call make the model redraw freely.
- Repeat the preservation list on every call: same camera angle, same layout, same brightness, same faces. Saying it once at the start of a chain is not enough.
- Start from the cleanest base you have. A good intermediate result makes a better source than the original plus five changes.
- Long chains drift: colors darken or warm up, faces move after four or five steps. Counter it in the prompt ("preserve the original brightness, neutral skin tone"), or restart the chain from the original with `images`.
- With several input images, label their roles: "Image 1: the product photo. Image 2: the style reference." Say what transfers and what stays.
- When exact pixel preservation is required, prompting alone will not hold it. Edit, then composite only the changed region back onto the original.

### When the safety system rejects a prompt

The tools send your prompt to the image service exactly as written; no model rewrites it on the way, so what you write is what gets drawn. A prompt the service's safety system refuses comes back as `moderation_blocked` with the stage and categories it flagged, and no image.

1. Tell the user it was refused and which category was flagged.
2. If you rewrite the prompt to get past it, say what you changed before you retry, such as a garment you swapped or a word you dropped. The rewrite is yours and the user sees it.
3. Refusals add up on the account for a short while. After two or three in a row, wait a few minutes before retrying instead of rewording immediately.

## Iteration workflow

- Generate one image first. Inspect the result against every clause of your prompt before spending more.
- Correct deviations by editing the prompt, not by hoping. Name what was wrong and what stays fixed.
- Make variants only after the prompt is proven. Ten variants of a bad prompt are ten bad images.
- Keep the full prompt text in the conversation. It is your reproducibility record: anyone can re-run the exact call later, and you can diff prompt versions when results drift.
