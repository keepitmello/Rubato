import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { acquireEgoApp, egoAppLockPort, parseEgoProcesses, withEgoWorkerFrame } from "./src/research/ego-app-lifetime.mjs";
import { stopWorker, workerFiles } from "./src/research/worker-control.mjs";

const runner = new URL("./src/research/ego-browser-run.mjs", import.meta.url).href;
const lifetime = new URL("./src/research/ego-app-lifetime.mjs", import.meta.url).href;
const app = { pid: 40_738, born: "123456789", fromCli: true };

test("Windows paths with different casing or separators share one lease lock", () => {
	assert.equal(egoAppLockPort("C:\\Users\\Alice\\.rubato\\ego-app-lifetime.json", "win32"),
		egoAppLockPort("c:/users/alice/.rubato/ego-app-lifetime.json", "win32"));
});

function fixture(t) {
	const home = mkdtempSync(join(tmpdir(), "ego-app-lifetime-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const env = { ...process.env, HOME: home, USERPROFILE: home };
	const appFile = join(home, "fake-app.json");
	const log = join(home, "app-events");
	const wrapper = join(home, "runner.mjs");
	writeFileSync(wrapper, `
		import { existsSync, appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
		import { runEgoBrowserWorker } from ${JSON.stringify(runner)};
		import { acquireEgoApp } from ${JSON.stringify(lifetime)};
		const appFile = ${JSON.stringify(appFile)}, log = ${JSON.stringify(log)};
		await runEgoBrowserWorker({ acquireApp: ({ env }) => acquireEgoApp({
			env, platform: process.env.FIXTURE_PLATFORM,
			listApps: async () => existsSync(appFile) ? [JSON.parse(readFileSync(appFile, "utf8"))] : [],
			boot: async () => {
				appendFileSync(log, "boot\\n");
				writeFileSync(appFile, JSON.stringify(${JSON.stringify(app)}));
			},
			canClose: async spaces => spaces.every(name => /^Rubato-/.test(name)),
			quit: async () => {
				appendFileSync(log, "quit\\n");
				rmSync(appFile);
			},
		}) });
	`);
	function start(name, mode, platform, timeout = 8_000) {
		const dir = join(home, name);
		mkdirSync(dir);
		const pi = join(dir, "fake-provider.mjs");
		const prompt = join(dir, "prompt.md");
		const ready = join(dir, "ready");
		const done = join(dir, "done");
		writeFileSync(prompt, "Local worker receipt, no browser activity.");
		writeFileSync(pi, `
			import { existsSync, writeFileSync } from "node:fs";
			import { setTimeout } from "node:timers/promises";
			const prompt = process.argv[process.argv.indexOf("--system-prompt") + 1];
			if (!prompt.includes('Use "Rubato-')) throw Error("missing assigned TaskSpace");
			writeFileSync(${JSON.stringify(ready)}, "");
			while (!existsSync(${JSON.stringify(done)})) await setTimeout(20);
			if (${JSON.stringify(mode)} === "failure") throw Error("test provider failed");
			if (${JSON.stringify(mode)} === "late-takeover") writeFileSync(${JSON.stringify(workerFiles(dir).stop)}, "keep-browser");
			console.log(JSON.stringify({ type:"agent_end", messages:[{
				role:"assistant", stopReason:"stop", content:[{ type:"text", text:"done" }],
			}] }));
		`);
		const child = spawn(process.execPath, [wrapper, "--prompt-file", prompt, "--model", "test/model", "--timeout-ms", String(timeout)], {
			env: { ...env, FIXTURE_PLATFORM: platform, RUBATO_PI_BIN: pi },
			stdio: ["ignore", "pipe", "pipe"],
		});
		t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
		let stdout = "", stderr = "";
		child.stdout.on("data", b => { stdout += b; });
		child.stderr.on("data", b => { stderr += b; });
		const receipt = new Promise((resolve, reject) => {
			child.once("error", reject);
			child.once("close", code => {
				try { resolve({ code, result: JSON.parse(stdout) }); }
				catch { reject(new Error(`Worker ${name} exited ${code}: ${stderr} ${stdout}`)); }
			});
		});
		return { ready, finish: () => writeFileSync(done, ""), receipt, dir };
	}
	return { env, home, appFile, log, start };
}

async function ready(...workers) {
	const deadline = Date.now() + 5_000;
	while (!workers.every(w => existsSync(w.ready))) {
		assert.ok(Date.now() < deadline, "provider subprocess did not get to the test barrier");
		await delay(15);
	}
}

for (const platform of ["darwin", "win32"]) {
	test(`${platform}: simultaneous isolated runners keep Ego until the last provider succeeds, fails or times out`, async t => {
		const f = fixture(t);
		// All providers run as subprocesses under real runner processes. Their
		// finish paths contend on the same host lease, like native + ACP tasks.
		const success = f.start("first", "success", platform);
		const failure = f.start("middle", "failure", platform);
		const timeout = f.start("last", "timeout", platform, 2200);
		await ready(success, failure, timeout);
		assert.equal(readFileSync(f.log, "utf8"), "boot\n");
		success.finish();
		failure.finish();
		assert.equal((await success.receipt).result.ok, true);
		assert.match((await failure.receipt).result.error, /test provider failed/);
		assert.equal(readFileSync(f.log, "utf8"), "boot\n");
		assert.equal(existsSync(f.appFile), true);
		assert.equal((await timeout.receipt).result.timedOut, true);
		assert.equal(existsSync(f.appFile), false);
		assert.equal(readFileSync(f.log, "utf8"), "boot\nquit\n");
		assert.equal(JSON.parse(readFileSync(workerFiles(timeout.dir).result, "utf8")).timedOut, true);
	});
}

for (const mode of ["success", "failure"]) {
	test(`a final ${mode} receipt follows the app exit`, async t => {
		const f = fixture(t);
		const worker = f.start(mode, mode, "darwin");
		await ready(worker);
		worker.finish();
		const { result } = await worker.receipt;
		assert.equal(result.ok, mode === "success");
		assert.equal(existsSync(f.appFile), false);
		assert.equal(readFileSync(f.log, "utf8"), "boot\nquit\n");
	});
}

test("stopping an Ego worker for manual takeover preserves the app", async t => {
	const f = fixture(t);
	const worker = f.start("takeover", "success", "win32");
	await ready(worker);
	const receipt = await stopWorker(worker.dir, { keepBrowser: true });
	assert.equal(receipt.stopped, true);
	await worker.receipt;
	assert.equal(existsSync(f.appFile), true);
	assert.equal(readFileSync(f.log, "utf8"), "boot\n");
});

test("manual takeover still wins when the provider exits before its next stop poll", async t => {
	const f = fixture(t);
	const worker = f.start("late", "late-takeover", "darwin");
	await ready(worker);
	worker.finish();
	await worker.receipt;
	assert.equal(readFileSync(f.log, "utf8"), "boot\n");
	assert.equal(existsSync(f.appFile), true);
});

test("pre-existing app and a replacement process are not closed", async t => {
	const f = fixture(t);
	writeFileSync(f.appFile, JSON.stringify({ ...app, fromCli: false }));
	const existing = f.start("existing", "success", "darwin");
	await ready(existing);
	existing.finish();
	await existing.receipt;
	assert.equal(existsSync(f.appFile), true);
	assert.equal(existsSync(f.log), false);
	rmSync(f.appFile);

	const managed = f.start("managed", "success", "darwin");
	await ready(managed);
	writeFileSync(f.appFile, JSON.stringify({ ...app, born: "987654321" }));
	managed.finish();
	await managed.receipt;
	assert.equal(readFileSync(f.log, "utf8"), "boot\n");
	assert.equal(existsSync(f.appFile), true);
});

test("shared Ego reclaims only the departing worker's abandoned agent tabs and bounds lease history", async t => {
	const f = fixture(t);
	const spaces = new Map();
	const finished = [];
	const AsyncFunction = (async () => {}).constructor;
	const opts = {
		env: f.env, platform: "darwin", listApps: async () => [app],
		quit: () => assert.fail("borrowed app"),
		runCleanup: async script => {
			let empty;
			await new AsyncFunction("listTaskSpaces", "taskSpace", "console", script)(
				async () => [...spaces.values()],
				async id => ({
					tabs: async () => spaces.get(id).tabs,
					finish: async options => {
						assert.deepEqual(options, { keep: [] });
						finished.push(id);
						spaces.delete(id);
					},
				}),
				{ log: text => { empty = text.endsWith(":true"); } },
			);
			return empty;
		},
	};
	const add = async (id, ownership = "agent", openedBy = "agent") => {
		const lease = await acquireEgoApp(opts);
		spaces.set(id, { id, name: lease.space, ownership, tabs: [{ openedBy }] });
		return lease;
	};
	const ongoing = await add(1);
	const abandoned = await add(2);
	const mixed = await add(3, "agent", "user");
	const handedOff = await add(4, "user");
	const takeover = await add(5);
	const state = () => JSON.parse(readFileSync(join(f.home, ".rubato", "ego-app-lifetime.json"), "utf8"));
	await abandoned.release();
	await abandoned.release();
	assert.deepEqual(finished, [2]);
	await mixed.release();
	await handedOff.release();
	await takeover.release({ preserveApp: true });
	assert.deepEqual(state().spaces, [ongoing.space]);
	await ongoing.release();
	assert.deepEqual(finished, [2, 1]);
	assert.deepEqual([...spaces.keys()], [3, 4, 5]);
	assert.deepEqual(state(), { tasks: [], owned: null, spaces: [] });
});

test("the next release recovers a dead worker's space only in the same Rubato-owned app", async t => {
	const f = fixture(t);
	let apps = [];
	let cleaned;
	const opts = {
		env: f.env, platform: "darwin", listApps: async () => apps,
		boot: async () => { apps = [app]; },
		canClose: async names => { cleaned = names; return true; },
		quit: async () => { apps = []; },
		live: pid => pid === process.pid,
	};
	const dead = await acquireEgoApp({ ...opts, pid: -1 });
	const next = await acquireEgoApp(opts);
	await next.release();
	assert.deepEqual(cleaned, [dead.space, next.space]);
	assert.deepEqual(apps, []);

	apps = [app];
	const borrowed = await acquireEgoApp({ ...opts, pid: -1 });
	const current = await acquireEgoApp(opts);
	await current.release();
	assert.deepEqual(cleaned, [current.space]);
	assert.deepEqual(apps, [app]);
});

test("a hand-off preserves the app; a new task cannot start during the last task's teardown", async t => {
	const f = fixture(t);
	let apps = [];
	let quits = 0;
	let notifyCleaning, finishCleaning;
	const cleaning = new Promise(r => { notifyCleaning = r; });
	const barrier = new Promise(r => { finishCleaning = r; });
	let protect = false;
	const opts = {
		env: f.env, platform: "darwin", listApps: async () => apps,
		boot: async () => { apps = [app]; }, canClose: async () => !protect,
		quit: async () => { ++quits; notifyCleaning(); await barrier; apps = []; },
	};
	const first = await acquireEgoApp(opts);
	const releasing = first.release();
	await cleaning;
	const queued = acquireEgoApp(opts);
	finishCleaning();
	await releasing;
	const second = await queued;
	assert.equal(quits, 1);
	assert.deepEqual(apps, [app]);
	protect = true;
	await second.release();
	assert.equal(quits, 1);
	assert.deepEqual(apps, [app]);
});

test("in-flight worker mirroring finishes before the app exits and later polls do not launch it", async t => {
	const f = fixture(t);
	let closed = false, captureEntered, finishCapture;
	const capturing = new Promise(r => { captureEntered = r; });
	const barrier = new Promise(r => { finishCapture = r; });
	const opts = { env: f.env, platform: "darwin" };
	const lease = await acquireEgoApp({
		...opts, listApps: async () => existsSync(f.appFile) ? [app] : [],
		boot: async () => writeFileSync(f.appFile, ""),
		canClose: async () => true, quit: async () => { closed = true; },
	});
	const frame = withEgoWorkerFrame(async () => {
		captureEntered();
		await barrier;
		assert.equal(closed, false);
		return "frame";
	}, opts);
	await capturing;
	const released = lease.release();
	finishCapture();
	assert.equal(await frame, "frame");
	await released;
	assert.equal(closed, true);
	assert.equal(await withEgoWorkerFrame(() => assert.fail("must not run an idle capture"), opts), null);
});

test("process queries distinguish vendor bootstrap from manual launch and Chromium subprocesses", () => {
	const mac = "401 Tue Dec 22 04:07:08 2026 /Applications/ego lite.app/Contents/MacOS/ego lite";
	assert.deepEqual(parseEgoProcesses(`${mac} --startup-ego-browser-service\n${mac.replace("401", "402")} --type=utility`, "darwin"),
		[{ pid: 401, born: "Tue Dec 22 04:07:08 2026", fromCli: true }]);
	const win = [
		{ Name: "ego.exe", ProcessId: 24, Born: "100", CommandLine: '"C:\\App\\ego.exe"' },
		{ Name: "ego.exe", ProcessId: 32, Born: "120", CommandLine: '"C:\\App\\ego.exe" --type=renderer' },
		{ Name: "ego lite.exe", ProcessId: 33, Born: "130", CommandLine: '"C:\\App\\ego lite.exe" --startup-ego-browser-service' },
	];
	assert.deepEqual(parseEgoProcesses(JSON.stringify(win), "win32"),
		[{ pid: 24, born: "100", fromCli: false }, { pid: 33, born: "130", fromCli: true }]);
});
