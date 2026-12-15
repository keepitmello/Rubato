import { randomUUID } from "node:crypto";
import { createCuaDriver } from "./src/research/cua-v2/driver.mjs";
const driver = createCuaDriver({ session: randomUUID(), args: ["mcp", "--text-only"] });
try {
	await driver.connect();
	const windows = await driver.windows({});
	let checked = 0, unavailable = 0, invalid = 0;
	for (const w of windows.filter(w => w.is_on_screen && !w.layer).slice(0, 6)) {
		try {
			const raw = await driver.observe({ ...w, app: w.app_name }, { wait: true });
			checked++;
			if (raw.elements.some(e => e.element_token && !e.element_token.startsWith(raw.snapshot_id + ":"))) invalid++;
		} catch { unavailable++; }
	}
	console.log({ checked, unavailable, invalid });
	if (invalid || !checked) process.exitCode = 1;
} finally { try { await driver.endSession(); } finally { await driver.close(); } }
