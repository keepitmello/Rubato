#!/usr/bin/env node
// Simple 2-step Deep Research runner for ChatGPT (GPT-6.3 Astra Pro / Max).
// Step 1: Browser worker (`aside exec` or `ego-browser-run.mjs`) visually picks
//         GPT-6.3 Astra Pro (or Max for xhigh), attaches packet/files, submits,
//         and returns the conversation URL (`/c/<id>`) immediately.
// Step 2: Lightweight backend poller checks `/backend-api/conversation/<id>`
//         every ~20s with zero LLM tokens until the Pro turn finishes, retrying
//         transient hiccups automatically and writing `response.md` + `result.json`.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolveWorkerNode } from "./browser-agent-config.mjs";
import { acquireEgoApp } from "./ego-app-lifetime.mjs";
import { watchWorkerStop, workerError, workerFiles } from "./worker-control.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EGO_BROWSER_RUNNER = join(HERE, "ego-browser-run.mjs");
const POLL_MARKER = "DEEP_RESEARCH_POLL_RESULT ";
const DEFAULT_TIMEOUT_MS = 65 * 60_000;
const DEFAULT_SUBMIT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 20_000;
const CONVERSATION_URL_RE = /https:\/\/chatgpt\.com\/(?:g\/[^/\s"'`<>]+\/)?c\/([0-9a-fA-F-]{8,})/;
const PROJECT_GIZMO_RE = /\/g\/(g-p-[0-9a-fA-F]+)/;
const ANSI_RE = /\x1b\[[0-9;]*m/g;

const KOREAN_UPLOAD_PREAMBLE = [
	"첨부한 독립형 컨텍스트 패킷을 검토하고, 그 안의 질문이나 작업에 답해 주세요.",
	"",
	"이 패킷 외의 저장소, 터미널, 이전 대화는 볼 수 없다고 가정하세요. 판단에 필요한 근거가 패킷에 부족하면 그 점을 명확히 밝혀 주세요.",
	"",
	"답변은 한국어 보고서로 작성해 주세요. 문제에 맞는 구조와 표현을 자유롭게 선택하되, 자연스럽고 이해하기 쉽게 설명해 주세요. 기술 용어와 영문 표현은 도움이 될 때 자유롭게 사용해도 됩니다.",
].join("\n");

const KOREAN_FOLLOWUP_PREAMBLE = [
	"같은 대화의 후속 질문입니다. 이전 답변과 첨부한 패킷을 함께 보고 답해 주세요.",
	"",
	"판단에 필요한 근거가 부족하면 그 점을 명확히 밝혀 주세요.",
	"",
	"답변은 한국어 보고서로 작성해 주세요. 문제에 맞는 구조와 표현을 자유롭게 선택하되, 자연스럽고 이해하기 쉽게 설명해 주세요. 기술 용어와 영문 표현은 도움이 될 때 자유롭게 사용해도 됩니다.",
].join("\n");

export function loadProjectConfig(env = process.env, envFilePath = join(homedir(), ".codex", "outpost.env")) {
	let projectUrl = env.CONSULT_CHATGPT_URL || env.OUTPOST_PROJECT_URL || "";
	let projectName = env.CONSULT_PROJECT_NAME || "";
	if ((!projectUrl || !projectName) && existsSync(envFilePath)) {
		try {
			for (const raw of readFileSync(envFilePath, "utf8").split(/\r?\n/)) {
				const line = raw.trim();
				if (!line || line.startsWith("#") || !line.includes("=")) continue;
				const idx = line.indexOf("=");
				const key = line.slice(0, idx).trim();
				const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
				if (key === "CONSULT_CHATGPT_URL" && !projectUrl) projectUrl = val;
				if (key === "CONSULT_PROJECT_NAME" && !projectName) projectName = val;
			}
		} catch { /* ignore unreadable env file */ }
	}
	return {
		projectUrl: projectUrl || "https://chatgpt.com/",
		projectName: projectName || "Work",
	};
}

export function extractConversationUrl(text) {
	if (typeof text !== "string" || !text) return "";
	const clean = text.replace(ANSI_RE, "");
	const match = clean.match(CONVERSATION_URL_RE);
	return match ? match[0] : "";
}

export function extractConversationId(url) {
	if (typeof url !== "string") return "";
	const match = url.match(/\/c\/([0-9a-fA-F-]{8,})/);
	return match ? match[1] : "";
}

export function extractProjectGizmoId(url) {
	if (typeof url !== "string") return "";
	const match = url.match(PROJECT_GIZMO_RE);
	return match ? match[1] : "";
}

export function buildComposerMessage(runId, isContinuation = false) {
	const preamble = isContinuation ? KOREAN_FOLLOWUP_PREAMBLE : KOREAN_UPLOAD_PREAMBLE;
	return `ID: ${runId}\n답변 첫 줄에 위 ID를 그대로 써 주세요.\n\n${preamble}`;
}

export function buildSubmitPrompt({ targetUrl, quality, runId, packetPath, attachments = [], isContinuation = false }) {
	const isPro = quality !== "xhigh";
	const targetModel = "GPT-6.3 Astra";
	const targetTier = isPro ? "Pro" : "Max";
	const targetLabel = isPro ? "6.3 Astra Pro" : "6.3 Astra Max";
	const files = [packetPath, ...attachments].filter(Boolean);
	const composerMessage = buildComposerMessage(runId, isContinuation);

	return [
		"Submit one prompt to ChatGPT web and return the conversation URL immediately. Do NOT wait for the reply to finish.",
		"",
		"## Target",
		`- URL to open in a fresh tab: ${targetUrl}`,
		`- Required model: ${targetModel}`,
		`- Required reasoning tier: ${targetTier} (the model picker button should show "${targetLabel}" or equivalent for ${targetModel} + ${targetTier})`,
		"",
		"## Files to attach",
		...files.map((f) => `- ${f}`),
		"",
		"## Exact composer message to enter",
		"```",
		composerMessage,
		"```",
		"",
		"## Steps",
		`1. Open a new tab and navigate to ${targetUrl}. Wait for the composer to load.`,
		`2. Open the model/reasoning picker button (e.g. "ChatGPT 모델 선택" or current model label). Verify "${targetModel}" is selected under the model menu, and set the power/reasoning slider to "${targetTier}" (${isPro ? "highest stop" : "stop just below Pro"}). Close the picker and confirm the button shows "${targetLabel}" (or ${targetModel} at ${targetTier}).`,
		"3. Attach ALL files listed above via the composer file upload input (choose the <input type='file'> that accepts general files, not image-only). Wait until every file chip finishes uploading.",
		"4. Paste the exact composer message above (preserving the `ID: ...` first line verbatim) into the prompt editor.",
		"5. Click the Send button.",
		isContinuation
			? `6. Wait ONLY until the user message with "ID: ${runId}" appears in the thread and generation starts (or Stop button appears). Do NOT wait for the assistant reply to complete.`
			: "6. Wait ONLY until the URL updates to `https://chatgpt.com/.../c/<conversation-id>` (or the user turn appears and generation starts). Do NOT wait for the assistant reply to complete.",
		"7. Close the temporary tab you opened.",
		"",
		"## Output format",
		'Return ONLY a single JSON object (no extra commentary):',
		'{"submitted": true, "conversationUrl": "https://chatgpt.com/...", "modelLabel": "..."}',
		'If login, CAPTCHA, or a hard blocker prevents submission, return:',
		'{"submitted": false, "error": "short reason"}',
	].join("\n");
}

export function buildBackendPollScript({ conversationId, projectGizmoId, runId, backend, space }) {
	const pollArg = {
		conversationId: conversationId || "",
		projectGizmoId: projectGizmoId || "",
		runId: runId || "",
	};

	// Runs inside chatgpt.com page context; shared identically between Aside and ego.
	const pageEvalFn = async (arg) => {
		const marker = arg.runId ? `ID: ${arg.runId}` : "";
		const sessionRes = await fetch("/api/auth/session", { credentials: "include" });
		if (!sessionRes.ok) return { error: `session_http_${sessionRes.status}` };
		const session = await sessionRes.json().catch(() => null);
		const token = session && session.accessToken;
		if (!token) return { error: "not_signed_in" };

		const baseHeaders = { Authorization: `Bearer ${token}` };
		async function fetchWithWorkspace(path) {
			let res = await fetch(path, { headers: baseHeaders });
			if (res.status !== 403 && res.status !== 404) return res;
			const acctRes = await fetch("/backend-api/accounts/check/v4-2023-04-27", { headers: baseHeaders }).catch(() => null);
			if (!acctRes || !acctRes.ok) return res;
			const acctData = await acctRes.json().catch(() => null);
			const accounts = (acctData && acctData.accounts) || {};
			for (const id of Object.keys(accounts)) {
				if (!id || id === "default") continue;
				const tryRes = await fetch(path, { headers: { ...baseHeaders, "chatgpt-account-id": id } }).catch(() => null);
				if (tryRes && tryRes.ok) return tryRes;
			}
			return res;
		}

		function textOfMessage(msg) {
			const content = msg && msg.content;
			if (!content) return "";
			if (Array.isArray(content.parts)) {
				return content.parts.filter((p) => typeof p === "string").join("\n").trim();
			}
			if (typeof content.text === "string") return content.text.trim();
			return "";
		}

		function inspectConversation(convId, conv) {
			const mapping = (conv && conv.mapping) || {};
			const nodes = Object.values(mapping);
			let userNodeId = null;
			if (marker) {
				for (const node of nodes) {
					const m = node && node.message;
					if (m && m.author && m.author.role === "user" && textOfMessage(m).includes(marker)) {
						userNodeId = node.id;
					}
				}
			}
			if (!userNodeId) {
				// Fall back to the latest user turn in the conversation
				let bestTime = -1;
				for (const node of nodes) {
					const m = node && node.message;
					if (m && m.author && m.author.role === "user") {
						const t = Number(m.create_time || 0);
						if (t >= bestTime) {
							bestTime = t;
							userNodeId = node.id;
						}
					}
				}
			}
			if (!userNodeId) return { found: false, finished: false };

			// Collect all descendant nodes of the target user turn
			const descendants = [];
			const queue = [...((mapping[userNodeId] && mapping[userNodeId].children) || [])];
			const seen = new Set();
			while (queue.length > 0) {
				const id = queue.shift();
				if (!id || seen.has(id)) continue;
				seen.add(id);
				const node = mapping[id];
				if (!node) continue;
				descendants.push(node);
				for (const childId of node.children || []) queue.push(childId);
			}

			let anyInProgress = false;
			let modelSlug = conv.default_model_slug || "";
			let bestReply = "";
			let bestReplyEndTurn = null;
			let bestReplyStatus = "";

			for (const node of descendants) {
				const m = node.message;
				if (!m) continue;
				const role = m.author && m.author.role;
				const status = m.status || "";
				const meta = m.metadata || {};
				if (meta.model_slug) modelSlug = meta.model_slug;
				if (status === "in_progress") anyInProgress = true;
				if (role === "assistant") {
					const isPreamble = Boolean(meta.is_thinking_preamble_message);
					const contentType = m.content && m.content.content_type;
					const text = textOfMessage(m);
					if (!isPreamble && contentType === "text" && text) {
						bestReply = text;
						bestReplyEndTurn = m.end_turn;
						bestReplyStatus = status;
					}
				}
			}

			const finished = Boolean(
				bestReply
				&& !anyInProgress
				&& bestReplyStatus !== "in_progress"
				&& bestReplyEndTurn !== false,
			);
			return {
				found: true,
				finished,
				conversationId: convId,
				conversationUrl: `https://chatgpt.com/c/${convId}`,
				modelSlug,
				responseText: finished ? bestReply : "",
				status: anyInProgress ? "in_progress" : (bestReply ? "finishing" : "thinking"),
			};
		}

		let targetConvId = arg.conversationId;
		if (targetConvId) {
			const res = await fetchWithWorkspace(`/backend-api/conversation/${targetConvId}`);
			if (!res.ok) return { error: `conversation_http_${res.status}`, conversationId: targetConvId };
			const conv = await res.json().catch(() => null);
			return inspectConversation(targetConvId, conv);
		}

		// Fallback: locate the conversation by runId in the project or recent list
		const listPaths = [];
		if (arg.projectGizmoId) listPaths.push(`/backend-api/gizmos/${arg.projectGizmoId}/conversations?cursor=0`);
		listPaths.push("/backend-api/conversations?offset=0&limit=10&order=updated");
		for (const listPath of listPaths) {
			const listRes = await fetchWithWorkspace(listPath);
			if (!listRes.ok) continue;
			const listData = await listRes.json().catch(() => null);
			const items = (listData && listData.items) || [];
			for (const item of items.slice(0, 8)) {
				if (!item || !item.id) continue;
				const cRes = await fetchWithWorkspace(`/backend-api/conversation/${item.id}`);
				if (!cRes.ok) continue;
				const conv = await cRes.json().catch(() => null);
				const inspected = inspectConversation(item.id, conv);
				if (inspected.found) return inspected;
			}
		}
		return { found: false, finished: false };
	};

	if (backend === "ego") {
		return [
			`const pollArg = ${JSON.stringify(pollArg)};`,
			`const pageEvalFn = ${pageEvalFn.toString()};`,
			`const task = await taskSpace(${JSON.stringify(space)});`,
			`try {`,
			`  const page = await task.newPage();`,
			`  await page.goto("https://chatgpt.com/");`,
			`  const result = await page.evaluate(pageEvalFn, pollArg);`,
			`  console.log(${JSON.stringify(POLL_MARKER)} + JSON.stringify(result));`,
			`} finally {`,
			`  await task.finish({ keep: [] });`,
			`}`,
		].join("\n");
	}

	return [
		`var pollArg = ${JSON.stringify(pollArg)};`,
		`var pageEvalFn = ${pageEvalFn.toString()};`,
		`var page = null;`,
		`try {`,
		`  page = await openTab('https://chatgpt.com/');`,
		`  await page.waitForLoadState('domcontentloaded');`,
		`  var result = await page.evaluate(pageEvalFn, pollArg);`,
		`  console.log(${JSON.stringify(POLL_MARKER)} + JSON.stringify(result));`,
		`} finally {`,
		`  if (page) await page.close().catch(() => {});`,
		`}`,
	].join("\n");
}

export function parsePollOutput(output) {
	if (typeof output !== "string") return null;
	for (const raw of output.split(/\r?\n/)) {
		const line = raw.replace(ANSI_RE, "").trim();
		const idx = line.indexOf(POLL_MARKER);
		if (idx === -1) continue;
		try {
			return JSON.parse(line.slice(idx + POLL_MARKER.length).trim());
		} catch { /* ignore malformed line */ }
	}
	return null;
}

export function parseCliArgs(argv) {
	const opts = {
		run: "",
		packet: "",
		quality: "pro",
		backend: "aside",
		thread: "",
		projectUrl: "",
		recover: "",
		attachments: [],
		model: "",
		fallbackModels: "",
		effort: "",
		timeoutMs: DEFAULT_TIMEOUT_MS,
		pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const next = () => argv[++i] ?? "";
		if (arg === "--run") opts.run = next();
		else if (arg.startsWith("--run=")) opts.run = arg.slice("--run=".length);
		else if (arg === "--packet") opts.packet = next();
		else if (arg.startsWith("--packet=")) opts.packet = arg.slice("--packet=".length);
		else if (arg === "--quality") opts.quality = next() || "pro";
		else if (arg.startsWith("--quality=")) opts.quality = arg.slice("--quality=".length) || "pro";
		else if (arg === "--backend") opts.backend = next() || "aside";
		else if (arg.startsWith("--backend=")) opts.backend = arg.slice("--backend=".length) || "aside";
		else if (arg === "--thread") opts.thread = next();
		else if (arg.startsWith("--thread=")) opts.thread = arg.slice("--thread=".length);
		else if (arg === "--project-url") opts.projectUrl = next();
		else if (arg.startsWith("--project-url=")) opts.projectUrl = arg.slice("--project-url=".length);
		else if (arg === "--recover") opts.recover = next();
		else if (arg.startsWith("--recover=")) opts.recover = arg.slice("--recover=".length);
		else if (arg === "--attach") { const v = next(); if (v) opts.attachments.push(v); }
		else if (arg.startsWith("--attach=")) { const v = arg.slice("--attach=".length); if (v) opts.attachments.push(v); }
		else if (arg === "--model") opts.model = next();
		else if (arg.startsWith("--model=")) opts.model = arg.slice("--model=".length);
		else if (arg === "--fallback-models") opts.fallbackModels = next();
		else if (arg.startsWith("--fallback-models=")) opts.fallbackModels = arg.slice("--fallback-models=".length);
		else if (arg === "--effort") opts.effort = next();
		else if (arg.startsWith("--effort=")) opts.effort = arg.slice("--effort=".length);
		else if (arg === "--timeout-ms") opts.timeoutMs = Number(next()) || DEFAULT_TIMEOUT_MS;
		else if (arg.startsWith("--timeout-ms=")) opts.timeoutMs = Number(arg.slice("--timeout-ms=".length)) || DEFAULT_TIMEOUT_MS;
		else if (arg === "--poll-interval-ms") opts.pollIntervalMs = Number(next()) || DEFAULT_POLL_INTERVAL_MS;
		else if (arg.startsWith("--poll-interval-ms=")) opts.pollIntervalMs = Number(arg.slice("--poll-interval-ms=".length)) || DEFAULT_POLL_INTERVAL_MS;
	}
	return opts;
}

function saveJson(path, value) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
	renameSync(tmp, path);
}

function appendProgress(runDir, message) {
	if (!runDir) return;
	try {
		const line = `${JSON.stringify({ time: new Date().toISOString(), text: message })}\n`;
		appendFileSync(workerFiles(runDir).progress, line, { mode: 0o600 });
	} catch { /* best-effort */ }
}

function spawnCollect(command, args, { input, timeoutMs, env = process.env, signal } = {}) {
	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(command, args, { env, stdio: [input != null ? "pipe" : "ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let timer = null;
		const onAbort = () => {
			try { child.kill("SIGTERM"); } catch { /* ignore */ }
		};
		if (signal) {
			if (signal.aborted) { onAbort(); }
			else signal.addEventListener("abort", onAbort, { once: true });
		}
		if (timeoutMs > 0) {
			timer = setTimeout(() => {
				timedOut = true;
				try { child.kill("SIGTERM"); } catch { /* ignore */ }
			}, timeoutMs);
			timer.unref();
		}
		child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
		child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
		child.on("error", (err) => {
			if (timer) clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			rejectPromise(err);
		});
		child.on("close", (code) => {
			if (timer) clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolvePromise({ code: code ?? 1, stdout, stderr, timedOut });
		});
		if (input != null) {
			child.stdin.end(input, "utf8");
		}
	});
}

async function runSubmitViaWorker(opts, runId, targetUrl, isContinuation, signal) {
	const submitPrompt = buildSubmitPrompt({
		targetUrl,
		quality: opts.quality,
		runId,
		packetPath: opts.packet,
		attachments: opts.attachments,
		isContinuation,
	});
	appendProgress(opts.run, `Submitting GPT-6.3 Astra ${opts.quality === "xhigh" ? "Max" : "Pro"} via ${opts.backend} worker...`);

	let rawOut = "";
	let rawErr = "";
	if (opts.backend === "ego") {
		const submitDir = join(opts.run, "submit-worker");
		mkdirSync(submitDir, { recursive: true, mode: 0o700 });
		const promptFile = join(submitDir, "prompt.md");
		writeFileSync(promptFile, submitPrompt, { mode: 0o600 });
		const workerNode = resolveWorkerNode();
		const args = [
			EGO_BROWSER_RUNNER,
			"--prompt-file", promptFile,
			"--tier", "light",
			"--timeout-ms", String(DEFAULT_SUBMIT_TIMEOUT_MS),
		];
		if (opts.model) args.push("--model", opts.model);
		if (opts.fallbackModels) args.push("--fallback-models", opts.fallbackModels);
		if (opts.effort) args.push("--effort", opts.effort);
		const env = { ...process.env };
		if (workerNode.stripElectronNode) delete env.ELECTRON_RUN_AS_NODE;
		const res = await spawnCollect(workerNode.command, args, {
			timeoutMs: DEFAULT_SUBMIT_TIMEOUT_MS + 30_000,
			env,
			signal,
		});
		rawOut = res.stdout;
		rawErr = res.stderr;
	} else {
		const res = await spawnCollect(
			"aside",
			["exec", "--json", "--permission=full-access", "--timeout=5m", "--", submitPrompt],
			{ timeoutMs: DEFAULT_SUBMIT_TIMEOUT_MS + 30_000, signal },
		);
		rawOut = res.stdout;
		rawErr = res.stderr;
	}

	let workerAnswer = rawOut;
	try {
		const parsed = JSON.parse(rawOut.trim().split(/\r?\n/).filter((l) => l.trim().startsWith("{")).at(-1) || "{}");
		if (typeof parsed.answer === "string" && parsed.answer.trim()) workerAnswer = parsed.answer;
	} catch { /* fall back to rawOut */ }

	const conversationUrl = extractConversationUrl(workerAnswer) || extractConversationUrl(rawOut) || extractConversationUrl(rawErr) || (isContinuation ? targetUrl : "");
	let explicitError = "";
	try {
		const jsonMatch = workerAnswer.match(/\{[\s\S]*"submitted"\s*:\s*(true|false)[\s\S]*\}/);
		if (jsonMatch) {
			const parsed = JSON.parse(jsonMatch[0]);
			if (parsed.submitted === false && parsed.error) explicitError = String(parsed.error);
		}
	} catch { /* ignore */ }

	return { conversationUrl, explicitError, rawAnswer: workerAnswer.slice(0, 1000) };
}

async function runSinglePoll({ conversationId, projectGizmoId, runId, backend, space, signal }) {
	const script = buildBackendPollScript({ conversationId, projectGizmoId, runId, backend, space });
	if (backend === "ego") {
		const res = await spawnCollect("ego-browser", ["nodejs"], {
			input: script,
			timeoutMs: 45_000,
			signal,
		});
		return parsePollOutput(`${res.stdout}\n${res.stderr}`);
	}
	const res = await spawnCollect("aside", ["repl", script], {
		timeoutMs: 45_000,
		signal,
	});
	return parsePollOutput(`${res.stdout}\n${res.stderr}`);
}

export async function runDeepResearch({
	acquireApp = acquireEgoApp, pollOnce = runSinglePoll, argv = process.argv.slice(2),
} = {}) {
	const opts = parseCliArgs(argv);
	let runDir = opts.run;
	let receiptPath = "";
	let existing = null;

	if (opts.recover) {
		receiptPath = resolve(opts.recover);
		runDir = dirname(receiptPath);
		opts.run = runDir;
		try {
			existing = JSON.parse(readFileSync(receiptPath, "utf8"));
		} catch (err) {
			throw new Error(`Cannot read recovery receipt: ${workerError(err)}`);
		}
		opts.quality = existing.quality || opts.quality;
		opts.backend = existing.backend || opts.backend;
		opts.projectUrl = existing.projectUrl || opts.projectUrl;
	} else {
		if (!runDir) throw new Error("--run is required");
		if (!opts.packet) throw new Error("--packet is required");
		runDir = resolve(runDir);
		opts.run = runDir;
		receiptPath = join(runDir, "result.json");
		if (existsSync(receiptPath)) {
			try { existing = JSON.parse(readFileSync(receiptPath, "utf8")); } catch { existing = null; }
		}
	}

	const projectUrl = opts.projectUrl || loadProjectConfig().projectUrl;
	const isContinuation = Boolean(opts.thread && extractConversationId(opts.thread));
	const targetUrl = isContinuation ? opts.thread : projectUrl;
	const projectGizmoId = extractProjectGizmoId(projectUrl);
	const runId = existing?.id || randomBytes(16).toString("hex");

	const controller = new AbortController();
	const unwatchStop = watchWorkerStop(runDir, () => controller.abort());
	let egoLease;

	try {
		if (opts.backend === "ego") {
			egoLease = await acquireApp();
		}

		let conversationUrl = existing?.conversationUrl || (isContinuation ? targetUrl : "");
		let submitted = Boolean(opts.recover || (existing && existing.status === "submitted_pending"));

		if (!submitted) {
			const sub = await runSubmitViaWorker(opts, runId, targetUrl, isContinuation, controller.signal);
			if (sub.explicitError && !sub.conversationUrl) {
				saveJson(receiptPath, {
					id: runId,
					quality: opts.quality,
					backend: opts.backend,
					projectUrl,
					ok: false,
					modelOk: false,
					status: "submit_failed",
					error: sub.explicitError,
				});
				process.stdout.write(`${JSON.stringify({ ok: false, error: sub.explicitError })}\n`);
				process.exitCode = 1;
				return;
			}
			conversationUrl = sub.conversationUrl || conversationUrl;
			saveJson(receiptPath, {
				id: runId,
				quality: opts.quality,
				backend: opts.backend,
				projectUrl,
				conversationUrl,
				ok: false,
				modelOk: false,
				status: "submitted_pending",
				submittedAt: new Date().toISOString(),
			});
			appendProgress(runDir, conversationUrl
				? `Submitted (${conversationUrl}). Waiting for reply...`
				: "Submitted. Locating conversation and waiting for reply...");
		} else {
			appendProgress(runDir, `Resuming wait for ${conversationUrl || runId}...`);
		}

		const deadline = Date.now() + opts.timeoutMs;
		let lastProgressAt = 0;
		let missingConsecutive = 0;
		const startedWaitAt = Date.now();

		while (Date.now() < deadline) {
			if (controller.signal.aborted) {
				saveJson(receiptPath, {
					id: runId,
					quality: opts.quality,
					backend: opts.backend,
					projectUrl,
					conversationUrl,
					ok: false,
					modelOk: false,
					status: "stopped",
					error: "Stopped by user.",
				});
				process.exitCode = 1;
				return;
			}

			const convId = extractConversationId(conversationUrl);
			let poll = null;
			try {
				poll = await pollOnce({
					conversationId: convId,
					projectGizmoId,
					runId,
					backend: opts.backend,
					space: egoLease?.space,
					signal: controller.signal,
				});
			} catch (err) {
				appendProgress(runDir, `Transient poll error (retrying): ${workerError(err)}`);
			}

			if (poll?.conversationUrl && !conversationUrl) {
				conversationUrl = poll.conversationUrl;
				saveJson(receiptPath, {
					id: runId,
					quality: opts.quality,
					backend: opts.backend,
					projectUrl,
					conversationUrl,
					ok: false,
					modelOk: false,
					status: "submitted_pending",
				});
			}

			if (poll?.finished && poll.responseText) {
				const responsePath = join(runDir, "response.md");
				writeFileSync(responsePath, `${poll.responseText}\n`, { mode: 0o600 });
				const finalResult = {
					id: runId,
					quality: opts.quality,
					backend: opts.backend,
					projectUrl,
					conversationUrl: poll.conversationUrl || conversationUrl,
					modelSlug: poll.modelSlug || "gpt-6.3-astra-wm",
					ok: true,
					modelOk: true,
					status: "completed",
					completedAt: new Date().toISOString(),
				};
				saveJson(receiptPath, finalResult);
				appendProgress(runDir, `Completed (${finalResult.modelSlug}).`);
				process.stdout.write(`${JSON.stringify(finalResult)}\n`);
				return;
			}

			if (!convId && poll && poll.found === false) {
				missingConsecutive += 1;
				if (missingConsecutive >= 6) {
					const errMsg = "Could not locate submitted conversation in ChatGPT.";
					saveJson(receiptPath, {
						id: runId,
						quality: opts.quality,
						backend: opts.backend,
						projectUrl,
						conversationUrl,
						ok: false,
						modelOk: false,
						status: "not_found",
						error: errMsg,
					});
					process.stdout.write(`${JSON.stringify({ ok: false, error: errMsg })}\n`);
					process.exitCode = 1;
					return;
				}
			} else if (poll?.found) {
				missingConsecutive = 0;
			}

			if (Date.now() - lastProgressAt >= 60_000) {
				const mins = Math.max(1, Math.round((Date.now() - startedWaitAt) / 60_000));
				appendProgress(runDir, `Still waiting for ChatGPT (${mins}m elapsed, status: ${poll?.status || poll?.error || "polling"})...`);
				lastProgressAt = Date.now();
			}

			await sleep(opts.pollIntervalMs, undefined, { signal: controller.signal }).catch(() => {});
		}

		saveJson(receiptPath, {
			id: runId,
			quality: opts.quality,
			backend: opts.backend,
			projectUrl,
			conversationUrl,
			ok: false,
			modelOk: false,
			status: "submitted_pending",
			error: "Timed out waiting for ChatGPT response.",
		});
		process.exitCode = 1;
	} finally {
		unwatchStop();
		await egoLease?.release();
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runDeepResearch().catch((err) => {
		process.stderr.write(`${workerError(err)}\n`);
		process.exitCode = 1;
	});
}
