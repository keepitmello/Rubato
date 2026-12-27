import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const bootstrap = /(?:^|\s)--startup-ego-browser-service(?:[=\s]|$)/;
const utilityProcess = /(?:^|\s)--type=/;
const egoExecutable = /^ego(?: ?lite)?\.exe$/i;
const marker = "RUBATO_EGO_APP:";

function leaseFile(env, platform) {
	const home = platform === "win32" ? env.USERPROFILE ?? env.HOME : env.HOME ?? env.USERPROFILE;
	return join(home ?? homedir(), ".rubato", "ego-app-lifetime.json");
}

function powerShell(env, script) {
	const bin = join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	return run(bin, ["-NoProfile", "-NonInteractive", "-Command", script], { env, windowsHide: true, timeout: 8_000 });
}

export function parseEgoProcesses(stdout, platform) {
	if (platform === "win32") {
		return JSON.parse(stdout.trim() || "[]").filter(p => egoExecutable.test(p.Name) && !utilityProcess.test(p.CommandLine))
			.map(p => ({ pid: p.ProcessId, born: String(p.Born), fromCli: bootstrap.test(p.CommandLine) }));
	}
	return stdout.split(/\r?\n/).flatMap(line => {
		const match = line.match(/^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.+)$/);
		if (!match || !/^\S.*\/ego lite\.app\/Contents\/MacOS\/ego lite(?:\s|$)/i.test(match[3])
			|| utilityProcess.test(match[3])) return [];
		return [{ pid: Number(match[1]), born: match[2], fromCli: bootstrap.test(match[3]) }];
	});
}

async function listEgo(env, platform) {
	if (platform === "win32") {
		const { stdout } = await powerShell(env, `
			$ErrorActionPreference='Stop';
			$session = (Get-Process -Id $PID).SessionId;
			$apps = @(Get-CimInstance Win32_Process -Filter "Name='ego.exe' OR Name='ego lite.exe' OR Name='egolite.exe'" |
				Where-Object { $_.SessionId -eq $session -and $_.CreationDate -and $_.CommandLine } |
				Select-Object Name,ProcessId,CommandLine,@{n='Born';e={$_.CreationDate.ToFileTimeUtc().ToString()}});
			ConvertTo-Json -Compress -InputObject $apps
		`);
		return parseEgoProcesses(stdout, platform);
	}
	const { stdout } = await run("/bin/ps", ["-xww", "-o", "pid=,lstart=,command="],
		{ env: { ...env, LC_ALL: "C" }, timeout: 2_000, maxBuffer: 8 * 1024 * 1024 });
	return parseEgoProcesses(stdout, platform);
}

function sameProcess(a, b) {
	return Boolean(a?.born && a.pid === b?.pid && a.born === b.born);
}

function isAlive(pid) {
	if (!Number.isSafeInteger(pid) || pid < 1) return false;
	try { process.kill(pid, 0); return true; }
	catch (error) { return error.code !== "ESRCH"; }
}

// Workers include detached native sessions and separate ACP MCP subprocesses.
// An OS-owned loopback listener is a short-lived mutex shared by those processes.
// It isn't a service or an API. The OS drops it even if a worker is force-killed.
export function egoAppLockPort(file, platform) {
	const key = platform === "win32" ? win32.resolve(file).toLowerCase() : resolve(file);
	return 20_000 + createHash("sha256").update(key).digest().readUInt16BE() % 20_000;
}

async function withLock(file, platform, fn) {
	const port = egoAppLockPort(file, platform);
	const deadline = Date.now() + 45_000;
	let server;
	while (true) {
		server = createServer(socket => socket.destroy());
		try {
			await new Promise((resolve, reject) => {
				server.once("error", reject).listen({ host: "127.0.0.1", port, exclusive: true }, () => {
					server.off("error", reject);
					resolve();
				});
			});
			break;
		} catch (error) {
			if (error.code !== "EADDRINUSE" || Date.now() >= deadline) throw error;
			await delay(50);
		}
	}
	try { return await fn(); }
	finally { await new Promise(resolve => server.close(resolve)); }
}

async function readLease(file) {
	try { return JSON.parse(await readFile(file, "utf8")); }
	catch (error) {
		if (error.code !== "ENOENT") throw error;
		return { tasks: [], owned: null, spaces: [] };
	}
}

async function saveLease(file, state) {
	const temp = `${file}.${randomUUID()}.tmp`;
	await mkdir(dirname(file), { recursive: true, mode: 0o700 });
	await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
	await rename(temp, file);
}

async function runEgo(script, env) {
	const { stdout, stderr } = await run("ego-browser", ["nodejs", "-e", script],
		{ env, windowsHide: true, timeout: 12_000, maxBuffer: 1024 * 1024 });
	const line = `${stdout}\n${stderr}`.split(/\r?\n/).find(row => row.startsWith(marker));
	if (!line) throw new Error("Ego app did not acknowledge the lifecycle command.");
	return JSON.parse(line.slice(marker.length));
}

async function bootEgo(env) {
	return runEgo(`console.log(${JSON.stringify(`${marker}true`)});`, env);
}

function cleanupSpaceScript(names) {
	// A killed provider cannot run its own finally. Reclaim only its assigned
	// space, even in a borrowed browser or while another worker is running.
	return `
		const names = new Set(${JSON.stringify(names)});
		const spaces = await listTaskSpaces();
		if (!Array.isArray(spaces)) throw new Error("Cannot inspect Ego task spaces.");
		for (const space of spaces) {
			if (!names.has(space.name) || space.ownership !== "agent" || space.id == null) continue;
			const task = await taskSpace(space.id);
			const tabs = await task.tabs();
			if (!Array.isArray(tabs) || tabs.some(t => t.openedBy !== "agent")) continue;
			await task.finish({ keep: [] });
		}
		const remaining = await listTaskSpaces();
		console.log(${JSON.stringify(marker)} + JSON.stringify(Array.isArray(remaining) && remaining.length === 0));
	`;
}

async function quitEgo(app, env, platform, listApps) {
	if (!(await listApps()).some(candidate => candidate.fromCli && sameProcess(app, candidate))) return;
	if (platform === "win32") {
		// Close a normal Chromium window politely. With no window, target only
		// the same background process, never an image name or a process tree.
		await powerShell(env, `
			$ErrorActionPreference='Stop';
			$id = ${Number(app.pid)};
			$p = Get-Process -Id $id -ErrorAction SilentlyContinue;
			$birth = (Get-CimInstance Win32_Process -Filter "ProcessId=$id").CreationDate;
			if (-not $p -or -not $birth -or $birth.ToFileTimeUtc().ToString() -ne '${String(app.born).replace(/[^0-9]/g, "")}') { exit }
			$null = $p.CloseMainWindow();
			$deadline = [DateTime]::UtcNow.AddSeconds(4);
			while (-not $p.HasExited -and [DateTime]::UtcNow -lt $deadline) {
				$p.Refresh();
				if (-not $p.HasExited -and $p.MainWindowHandle -eq 0) { $p.Kill(); break }
				Start-Sleep -Milliseconds 100
			}
		`);
	} else {
		try { process.kill(app.pid, "SIGTERM"); }
		catch (error) { if (error.code !== "ESRCH") throw error; }
	}
	const until = Date.now() + 4_000;
	while ((await listApps()).some(candidate => sameProcess(app, candidate))) {
		if (Date.now() >= until) throw new Error("Ego app exit was not confirmed.");
		await delay(100);
	}
}

export async function acquireEgoApp({
	env = process.env, platform = process.platform,
	pid = process.pid, live = isAlive, listApps = () => listEgo(env, platform),
	boot = () => bootEgo(env), runCleanup = script => runEgo(script, env),
	canClose = names => runCleanup(cleanupSpaceScript(names)),
	quit = app => quitEgo(app, env, platform, listApps),
} = {}) {
	const space = `Rubato-${randomUUID()}`;
	if (!["darwin", "win32"].includes(platform)) return { space, release: async () => {} };
	const file = leaseFile(env, platform);
	const active = state => state.tasks.filter(task => live(task.pid));
	const app = await withLock(file, platform, async () => {
		const state = await readLease(file);
		state.tasks = active(state);
		let apps = await listApps();
		if (!apps.some(app => sameProcess(state.owned, app))) {
			state.owned = null;
			state.spaces = state.tasks.map(task => task.space);
		}
		if (!state.tasks.length && !apps.length) {
			// The vendor CLI starts the browser against the normal signed-in
			// profile. Track only a single process carrying its bootstrap flag.
			await boot().catch(() => {});
			apps = await listApps();
			if (apps.length === 1 && apps[0].fromCli) state.owned = apps[0];
		}
		state.tasks.push({ pid, space });
		state.spaces.push(space);
		await saveLease(file, state);
		return apps.length === 1 ? apps[0] : null;
	});

	return { space, release: ({ preserveApp = false } = {}) => withLock(file, platform, async () => {
		const state = await readLease(file);
		if (!state.tasks.some(task => task.space === space)) return;
		state.tasks = active(state).filter(task => task.space !== space);
		const activeSpaces = state.tasks.map(task => task.space);
		try {
			if (preserveApp) state.owned = null;
			else if (app) {
				const apps = await listApps();
				if (apps.length === 1 && sameProcess(app, apps[0])) {
					// A force-killed worker may have left a space in our own app.
					// Never sweep other workers' spaces in a borrowed browser.
					const names = sameProcess(state.owned, app)
						? state.spaces.filter(name => !activeSpaces.includes(name)) : [space];
					const empty = await canClose(names);
					if (empty && !state.tasks.length && apps[0].fromCli && sameProcess(state.owned, apps[0])) {
						await quit(state.owned);
					}
				}
			}
			if (!state.tasks.length) state.owned = null;
			state.spaces = activeSpaces;
		} finally {
			await saveLease(file, state);
		}
	}) };
}

// PiP polls must not be what starts or reopens the app. A capture which has
// begun is allowed to finish before the last worker shuts the browser down.
export async function withEgoWorkerFrame(fn, { env = process.env, platform = process.platform, takeover = false, workerPid } = {}) {
	if (!["darwin", "win32"].includes(platform)) return fn();
	const file = leaseFile(env, platform);
	return withLock(file, platform, async () => {
		const state = await readLease(file);
		const lease = state.tasks.find(task => (workerPid == null || task.pid === workerPid) && isAlive(task.pid));
		if (!lease && !(takeover && (await listEgo(env, platform)).length)) return null;
		return fn(lease?.space);
	});
}
