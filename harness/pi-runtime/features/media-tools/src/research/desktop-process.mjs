// The worker and Electron main share the same process identity and tree checks.
// Never trust an on-disk PID alone: the OS can reassign it after a crash.
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const command = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "/bin/ps";
const args = windows ? ["-NoProfile", "-NonInteractive", "-Command",
	"$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process | ForEach-Object { if ($_.CreationDate) { '{0} {1} {2}' -f $_.ProcessId,$_.ParentProcessId,$_.CreationDate.ToFileTimeUtc() } }"]
	: ["-axo", "pid=,ppid=,lstart=,stat="];
const options = { encoding: "utf8", windowsHide: true, timeout: 5000, env: { ...process.env, LC_ALL: "C" } };

function processes(text) {
	const table = new Map();
	for (const line of text.trim().split("\n")) {
		const [pid, parent, ...parts] = line.trim().split(/\s+/);
		if (!windows && parts.pop()?.startsWith("Z")) continue;
		if (Number(pid) > 0 && parts.length) table.set(Number(pid), { pid: Number(pid), parent: Number(parent), born: parts.join(" ") });
	}
	if (!table.has(process.pid)) throw new Error("Cannot verify desktop process identity");
	return table;
}

export function processIdentity(pid) {
	return processes(execFileSync(command, args, options)).get(pid);
}

async function snapshot() {
	return processes((await exec(command, args, options)).stdout);
}

function matches(table, identity) {
	return Boolean(identity?.born && identity.pid > 1 && table.get(identity.pid)?.born === identity.born);
}

export async function processesAlive(identities) {
	if (!identities?.length) return false;
	const table = await snapshot();
	return identities.some(identity => matches(table, identity));
}

// Snapshot even detached descendants before signalling the root. Keep their identities
// through reparenting; a successful signal is not proof of termination.
export async function terminateTree(identities, remember = () => {}) {
	const known = new Map(identities.filter(Boolean).map(item => [item.pid, item]));
	const start = Date.now();
	let escalated = false;
	for (;;) {
		const table = await snapshot();
		const live = new Set([...known.values()].filter(item => matches(table, item)).map(item => item.pid));
		if (!live.size) return;
		for (let size = -1; size !== live.size;) {
			size = live.size;
			for (const item of table.values()) if (live.has(item.parent)) live.add(item.pid);
		}
		const targets = [...live].reverse().map(pid => table.get(pid));
		const added = targets.filter(item => !known.has(item.pid));
		for (const item of added) known.set(item.pid, item);
		if (added.length) remember([...known.values()]);
		const force = windows || Date.now() - start >= 3000;
		if (escalated && Date.now() - start >= 6500) throw new Error("Desktop process tree exit not confirmed");
		for (const { pid } of targets) {
			if (pid === process.pid) throw new Error("Invalid desktop process owner");
			try { process.kill(pid, force ? "SIGKILL" : "SIGTERM"); }
			catch (error) { if (error.code !== "ESRCH") throw error; }
		}
		escalated ||= force;
		await sleep(force ? 100 : 50);
	}
}

// Called only from Electron main, against its own fixed ledger. The tray never
// accepts executable paths, job directories or commands from a mailbox.
export async function reconcileDesktopOrphan(root, session, stop, worker) {
	if (worker && await processesAlive([worker])) return true;
	let owner;
	try { owner = JSON.parse(readFileSync(join(root, "desktop-owner.json"), "utf8")); }
	catch (error) { if (error.code === "ENOENT") return false; throw error; }
	if (owner.session !== session || !owner.providers?.length) return false;
	if (await processesAlive([owner.worker])) return true;
	if (!stop) return processesAlive(owner.providers);
	await terminateTree(owner.providers);
	return false;
}
