// Deferred linked-environment peer delegation tools (`exposure: "search"` -> zero idle token cost).
// Calls Rubato GUI's local T3 bridge (`/rubato/peer/*`) so both Native Rubato (Pi) and AGY ACP
// sessions (leads and companions) can list linked machines, inspect capabilities, delegate tasks
// with automatic parent wake-up on completion, and read/message remote threads.
import { Type } from "typebox";
import { defineTool } from "../host-sdk.mjs";
import { importHarnessModule } from "../harness-root.mjs";
import { readAllocation, resolveSeatCandidates } from "../../../session-link/agent-allocation.mjs";

let cachedCallPeerBridge;
async function callPeerBridge(...args) {
	if (cachedCallPeerBridge === undefined) {
		try {
			const mod = await importHarnessModule("t3-integration/src/device-client.mjs");
			cachedCallPeerBridge = typeof mod?.callPeerBridge === "function" ? mod.callPeerBridge : null;
		} catch {
			cachedCallPeerBridge = null;
		}
	}
	if (!cachedCallPeerBridge) {
		throw new Error("Peer bridge is unavailable in standalone engine mode.");
	}
	return cachedCallPeerBridge(...args);
}

const optionalString = (description) => Type.Optional(Type.String({ minLength: 1, maxLength: 512, description }));

const modelSearch = optionalString("Filter the model list by name or ID (including models omitted from the default list).");
const linksParams = Type.Object({ search: modelSearch }, { additionalProperties: false });

const capabilitiesParams = Type.Object({
	environmentId: optionalString("Target linked environment ID from peer_links (omit for this machine)."),
	search: modelSearch,
}, { additionalProperties: false });

const delegateParams = Type.Object({
	environmentId: Type.String({
		minLength: 1,
		maxLength: 512,
		description: "Target linked environment ID from peer_links (the other Rubato machine).",
	}),
	task: Type.String({
		minLength: 1,
		maxLength: 32000,
		description: "Self-contained task brief for the remote Rubato agent (no parent history is carried).",
	}),
	title: optionalString("Short title for the remote child thread."),
	tier: Type.Optional(Type.Union([Type.Literal("standard"), Type.Literal("deep")], {
		description: "Allocation tier when model is omitted ('standard' default, or 'deep'). Ignored when an explicit model is passed.",
	})),
	model: optionalString("Optional model ID from the chosen provider in peer_links. Omit to auto-pick from Settings › Models via tier (defaults to 'standard')."),
	providerInstanceId: optionalString("Provider instance from peer_links. Specify model when changing providers."),
	driverKind: optionalString("Driver from peer_links if selecting by driver instead of providerInstanceId."),
	projectId: optionalString("Exact projectId from that machine in peer_links or peer_projects. Omit only to match the calling project's repository."),
	background: Type.Optional(Type.Boolean({
		description: "Return immediately and wake this conversation on completion (default true). False waits up to 45 seconds; timeout does not cancel the task.",
	})),
}, { additionalProperties: false });

const statusParams = Type.Object({
	taskId: Type.String({ minLength: 1, maxLength: 512, description: "Delegated task ID returned by peer_delegate." }),
}, { additionalProperties: false });

const cancelParams = Type.Object({
	taskId: Type.String({ minLength: 1, maxLength: 512, description: "Delegated task ID returned by peer_delegate." }),
	reason: optionalString("Optional cancellation reason."),
}, { additionalProperties: false });

const readThreadParams = Type.Object({
	environmentId: optionalString("Linked environment ID where the thread lives (omit for this machine)."),
	remoteThreadId: Type.String({ minLength: 1, maxLength: 512, description: "Thread ID to read on the target machine." }),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "Maximum number of recent messages/items to read." })),
}, { additionalProperties: false });

const sendThreadParams = Type.Object({
	environmentId: optionalString("Linked environment ID where the thread lives (omit for this machine)."),
	remoteThreadId: Type.String({ minLength: 1, maxLength: 512, description: "Thread ID to message on the target machine." }),
	message: Type.String({ minLength: 1, maxLength: 32000, description: "Follow-up message or instruction for the remote thread." }),
}, { additionalProperties: false });

const projectsParams = Type.Object({
	environmentId: optionalString("Exact environmentId or unique connected machine label. Omit for the directory, including work locations."),
	includeWorkLocations: Type.Optional(Type.Boolean({
		description: "Include all connected environments (including SSH WSL) and current work-location links from the desktop app (default: true).",
	})),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Optional max projects per page when querying a linked environment directly." })),
	cursor: Type.Optional(Type.Integer({ minimum: 0, description: "Optional pagination cursor." })),
}, { additionalProperties: false });

const workLocationParams = Type.Object({
	operation: Type.Optional(Type.Union([
		Type.Literal("link"),
		Type.Literal("connect"),
		Type.Literal("prefer"),
		Type.Literal("sync"),
		Type.Literal("pause_sync"),
		Type.Literal("resume_sync"),
		Type.Literal("move"),
		Type.Literal("create_project"),
		Type.Literal("reset"),
	], {
		description: "connect: attach a full-access linked peer. link (default): share project and user memory and set the work location. prefer: switch new chats to a linked targetProjectId. sync: transfer now and enable recurring sync for a linked pair; unlinked matching Git checkouts sync once without sharing memory. pause_sync / resume_sync: stop or enable recurring transfers for a linked pair using only the source project, preserving memory and default. move: copy and verify files, switch new chats and enable sync, keeping the source. create_project: register a folder only. reset: unlink memory and stop syncing without deleting projects.",
	})),
	sourceEnvironmentId: optionalString("Source machine environmentId or label (defaults to the primary/local machine)."),
	sourceProjectId: optionalString("Source project ID from peer_projects (or pass sourceWorkspaceRoot)."),
	sourceWorkspaceRoot: optionalString("Absolute folder path of the source project (alternative to sourceProjectId)."),
	targetEnvironmentId: optionalString("Connected machine label or environmentId from peer_projects. Windows and WSL route by path or project. create_project also accepts linked peers."),
	targetProjectId: optionalString("Existing project ID on the target machine (alternative to targetWorkspaceRoot for operation=\"link\")."),
	targetWorkspaceRoot: optionalString("Absolute folder path on the target machine (e.g. /home/user/code/app or C:\\Users\\...\\app). Auto-registered if not yet a project."),
	targetTitle: optionalString("Optional display title when creating/registering the target project."),
	createWorkspaceRootIfMissing: Type.Optional(Type.Boolean({
		description: "Create the folder on disk if it does not exist yet (default: false; only registers an existing folder).",
	})),
	syncFiles: Type.Optional(Type.Boolean({
		description: "link only: enable recurring two-way file sync for two folders. Defaults off for Git repositories and on for non-Git folders.",
	})),
	setAsDefault: Type.Optional(Type.Boolean({
		description: "Make the linked target machine the default work location for new chats (default: true).",
	})),
}, { additionalProperties: false });

function formatPeerResult(toolName, result) {
	if (!result.ok) {
		return {
			content: [{ type: "text", text: `${toolName} failed: ${result.error}` }],
			details: { toolName, ...result },
			isError: true,
		};
	}
	return {
		content: [{ type: "text", text: JSON.stringify(result.data ?? {}, null, 2) }],
		details: result.data ?? {},
	};
}

function matchPeerProviderModel(providers = [], candidates = [], { providerInstanceId, driverKind } = {}) {
	const filtered = providers.filter((p) =>
		(!providerInstanceId || p.providerInstanceId === providerInstanceId) &&
		(!driverKind || p.driverKind === driverKind),
	);
	const choices = filtered.slice().sort((a, b) =>
		Number(b.providerInstanceId === "rubato") - Number(a.providerInstanceId === "rubato"),
	).flatMap((p) => (p.models ?? []).map((model) => ({ providerInstanceId: p.providerInstanceId, model })));
	for (const candidate of candidates) {
		const raw = String(candidate ?? "").trim();
		if (!raw) continue;
		const parts = raw.split("/");
		const agy = parts[0]?.toLowerCase() === "agy" ? parts : null;
		let agySlot = null;
		let agyModel = null;
		if (agy && agy.length >= 2) {
			const acct = agy.length === 2 ? "default" : agy[1];
			agyModel = agy.length === 2 ? agy[1] : agy.slice(2).join("/");
			agySlot = ["default", "main"].includes(acct)
				? "agy-rubato-lead"
				: /^sub\d*$/.test(acct) ? `agy-rubato-lead-${acct}` : acct;
		}
		const wanted = agySlot && agyModel ? `agy/${agySlot}/${agyModel}` : raw;
		const match = choices.find((c) =>
			c.model.toLowerCase() === wanted.toLowerCase() ||
			c.model.toLowerCase() === raw.toLowerCase() ||
			(agySlot && agyModel && c.providerInstanceId === agySlot && c.model.toLowerCase() === agyModel.toLowerCase()) ||
			(!raw.includes("/") && c.model.toLowerCase().endsWith(`/${raw.toLowerCase()}`)),
		);
		if (match) return match;
	}
	return null;
}

async function resolvePeerTierModel(payload, callBridge, { signal, env = process.env } = {}) {
	const { tier, ...rest } = payload;
	if (typeof rest.model === "string" && rest.model.trim().length > 0) return rest;
	const seatId = tier === "deep" || tier === "main" ? "leadMain" : "leadLight";
	try {
		const { allocation } = readAllocation({ env });
		const candidates = resolveSeatCandidates({ seatId, allocation }).map((c) => c.model);
		if (candidates.length === 0) return rest;
		const listed = await callBridge("links", rest.sessionId ? { sessionId: rest.sessionId } : {}, { signal });
		if (!listed?.ok) return rest;
		const peers = Array.isArray(listed.data?.links) ? listed.data.links : [];
		const peer = peers.find((p) => p?.environmentId === rest.environmentId);
		const picked = peer ? matchPeerProviderModel(peer.providers, candidates, rest) : null;
		if (picked) {
			return {
				...rest,
				model: picked.model,
				...(rest.providerInstanceId ? {} : { providerInstanceId: picked.providerInstanceId }),
			};
		}
	} catch {
		// Fall back to server default when local allocation or peer links are unavailable.
	}
	return rest;
}

export function registerPeerTools(pi, { callBridge = callPeerBridge, env = process.env } = {}) {
	const register = (toolName, action, label, description, parameters, { transformParams, searchKeywords, annotations } = {}) => {
		pi.registerTool(defineTool({
			name: toolName,
			label,
			description,
			parameters,
			exposure: "search",
			searchGroup: "peer",
			searchKeywords,
			...(annotations ? { annotations } : {}),
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				// Pi binds its engine session ID to a provider thread. AGY's MCP session
				// uses the app thread ID. Neither is a path or a model-chosen parent.
				const { threadId, sessionFile, sessionId, ...input } = params ?? {};
				const payload = transformParams ? transformParams(input) : input;
				const caller = ctx?.sessionManager?.getSessionId?.();
				if (caller) payload.sessionId = caller;
				const finalPayload = action === "delegate"
					? await resolvePeerTierModel(payload, callBridge, { signal, env })
					: payload;
				try {
					return formatPeerResult(toolName, await callBridge(action, finalPayload, { signal }));
				} catch (error) {
					if (signal?.aborted) throw error;
					return formatPeerResult(toolName, { ok: false, error: error.message ?? String(error) });
				}
			},
		}));
	};

	register(
		"peer_links",
		"links",
		"Peer Linked Environments",
		"Find linked Rubato machines (Windows, Mac), access, projects and runnable models in one call. Use a reachable writable machine's environmentId, projectId, providerInstanceId and model with peer_delegate. For SSH/WSL and memory links use peer_projects.",
		linksParams,
		{
			searchKeywords: ["peer", "linked", "machine", "device", "windows", "mac", "remote", "environment", "list", "delegate", "projects", "models"],
			annotations: { readOnlyHint: true },
		},
	);
	register(
		"peer_capabilities",
		"capabilities",
		"Peer Capabilities",
		"Inspect detailed model options, runtime modes and provider constraints for one machine. peer_links already lists runnable model IDs.",
		capabilitiesParams,
		{ searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "models", "providers", "capabilities"] },
	);
	register(
		"peer_delegate",
		"delegate",
		"Peer Delegate Task",
		"Delegate from this active Rubato conversation to a linked machine. Follow Skill(dispatching) and Skill(model-guide) before choosing a model and writing the brief. Omit model to auto-pick via tier ('standard' default, or 'deep'), or pass an explicit model from peer_links. peer_links lists targets, projects and models. Returns taskId for peer_task_status / peer_task_cancel and remoteChild.threadId as remoteThreadId for peer_thread_read / peer_thread_send. Completion wakes this conversation.",
		delegateParams,
		{
			transformParams: (p) => ({ background: true, ...p }),
			searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "delegate", "launch", "start", "run", "task", "session", "agent"],
		},
	);
	register(
		"peer_task_status",
		"status",
		"Peer Task Status",
		"Check the status or read the final result of a delegated peer task by taskId.",
		statusParams,
		{ searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "status", "check", "progress", "result", "task"] },
	);
	register(
		"peer_task_cancel",
		"cancel",
		"Peer Task Cancel",
		"Cancel a running delegated peer task by taskId.",
		cancelParams,
		{ searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "cancel", "stop", "task"] },
	);
	register(
		"peer_thread_read",
		"read_thread",
		"Peer Thread Read",
		"Read messages and current state of a thread on a linked Rubato machine. Pair with peer_thread_send for follow-up instructions.",
		readThreadParams,
		{ searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "read", "check", "thread", "session", "messages"] },
	);
	register(
		"peer_thread_send",
		"send_thread",
		"Peer Thread Send",
		"Send a follow-up message or instruction to an existing thread on a linked Rubato machine.",
		sendThreadParams,
		{ searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "send", "message", "follow", "thread", "session"] },
	);
	register(
		"peer_projects",
		"projects",
		"Peer Projects & Work Locations",
		"List local, linked and connected projects. Omit environmentId for project presence, sync/transfer state, physical machines, work locations and memory links. Use canDelegate for peer_delegate and workLocationConnected for memory linking. Pass environmentId to page through one backend's projects.",
		projectsParams,
		{
			searchKeywords: ["peer", "linked", "machine", "windows", "mac", "wsl", "ssh", "remote", "project", "projects", "folder", "work", "location", "memory", "list"],
			annotations: { readOnlyHint: true },
		},
	);
	register(
		"peer_work_location",
		"work_location",
		"Peer Work Location & Memory Link",
		"Read peer_projects first. connect adds a full-access peer from peer_links to desktop work locations (targetEnvironmentId only; verify with peer_projects). Pause or resume file sync independently of shared memory. Link, sync files or move a project using targetProjectId or an absolute targetWorkspaceRoot. Existing conversations and models stay on their original host; moves keep the source intact. reset stops sharing. create_project registers a folder only.",
		workLocationParams,
		{
			transformParams: (p) => ({ operation: "link", ...p }),
			searchKeywords: ["peer", "linked", "machine", "windows", "mac", "wsl", "ssh", "remote", "project", "register", "create", "add", "work", "location", "link", "memory", "sync", "pause", "resume", "share", "move", "transfer"],
		},
	);
}
