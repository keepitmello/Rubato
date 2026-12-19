// Optional meter: the standalone reader also runs without the notes extension.
export function mediaBudget(ctx) {
	const id = ctx?.sessionManager?.getSessionId?.();
	const gate = globalThis[Symbol.for("rubato.history-notes.sessions.v1")]?.get(id);
	if (gate?.mediaBudget) return gate.mediaBudget();
	const usage = ctx?.getContextUsage?.();
	const full = usage?.contextWindow ?? ctx?.model?.contextWindow;
	if (Number.isFinite(usage?.tokens) && full > 0) return { remaining: Math.max(0, full - usage.tokens) };
	return {};
}

const boxes = { low: [640, 360], standard: [1366, 768], high: [1920, 1080] };

export function frameSize(stream, resolution) {
	const w = stream?.width || 1920;
	const h = stream?.height || 1080;
	if (resolution === "source") return { width: w, height: h };
	const [long, short] = boxes[resolution];
	const scale = Math.min(1, long / Math.max(w, h), short / Math.min(w, h));
	return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// Astra 6.3 measured ~1340 tokens per 1080p frame in a tool result and
// ~2450 as user input. Size a page for the upper end, not an average.
// Gemini rates are a reference, not a claim about ACP preprocessing.
export function mediaPlan({ gemini, native, resolution, size, fps, seconds, sound, budget, byteLimit }) {
	const pixels = size.width * size.height;
	const frameTokens = gemini ? (resolution === "low" ? 70 : 280) : Math.ceil(pixels / 840);
	const audioTokens = sound ? (gemini ? 32 : 25) : 0;
	const count = fps ? Math.max(1, Math.ceil(fps * seconds - 1e-8)) : 0;
	const { remaining, remainingBytes } = budget;
	const available = remaining ?? Infinity;
	// Pi projects each pending image-shaped part (including sound) at 1200
	// tokens until the provider reports actual usage. Respect both estimates.
	const usable = available - 256;
	const perFrame = frameTokens + 12 + (fps ? audioTokens / fps : 0);
	const projected = gemini ? Infinity : (usable - (sound ? 1200 : 0)) / 1212;
	const frameLimit = Math.floor(Math.min(usable / perFrame, projected));
	const bytes = Math.max(0, Math.min(byteLimit, Math.floor(((remainingBytes ?? Infinity) - 16384) * 0.75)));
	const describe = (frames = count, duration = seconds) => {
		const tokens = Math.ceil(frames * frameTokens + duration * audioTokens);
		const lower = !gemini && frames ? `${Math.ceil(frames * pixels / 1550 + duration * audioTokens)}–` : "";
		const window = remaining === undefined ? "unavailable" : `${remaining} tokens`;
		const space = remainingBytes === undefined ? "" : `, ${(remainingBytes / 1048576).toFixed(1)}MB request space`;
		const timing = fps ? `${frames} frames at ${fps} fps, ${native ? resolution : `${size.width}x${size.height}`}, ` : "";
		return `${timing}~${lower}${tokens} tokens (media estimate${gemini ? ", Gemini reference rates" : ""}). Remaining before read: ${window}${space}.`;
	};
	return { bytes, frameLimit, describe, audioSeconds: !gemini && usable < 1200 ? 0 : usable / audioTokens };
}
