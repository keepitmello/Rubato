import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

// Caller owns desktop.sqlite throughout. Never act on a PID, a window, or a task prompt.
export function desktopSessions(root) {
	const file = join(root, "desktop-sessions.json");
	let owners = [];
	try { owners = JSON.parse(readFileSync(file, "utf8")); }
	catch (error) { if (error.code !== "ENOENT") throw error; }
	if (!Array.isArray(owners) || owners.length > 8 || owners.some(o => !/^rubato-[a-f0-9]{32}$/.test(o?.session)))
		throw new Error("Invalid desktop session ledger");
	function save() {
		if (!owners.length) return rmSync(file, { force: true });
		const temp = file + ".tmp";
		writeFileSync(temp, JSON.stringify(owners), { mode: 0o600 });
		renameSync(temp, file);
	}
	const session = "rubato-" + randomUUID().replaceAll("-", "");
	return {
		session,
		async start(driver, generation) {
			for (const owner of owners.slice(0, 2)) {
				if (await driver.reconcileSession(owner.session)) owners = owners.filter(o => o !== owner);
			}
			if (owners.length >= 8) throw new Error("Desktop session cleanup required");
			owners.push({ session, generation, started: Date.now() });
			save();
			await driver.startSession();
		},
		ended() { owners = owners.filter(o => o.session !== session); save(); },
	};
}

export function interruptionGuard(root) {
	const read = () => {
		try { return readFileSync(join(root, "desktop-interruption"), "utf8"); }
		catch (error) { if (error.code !== "ENOENT") throw error; return ""; }
	};
	const initial = read();
	return () => initial !== read();
}
