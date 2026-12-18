// Deferred linked-environment peer delegation tools (`exposure: "search"` -> zero idle token cost).
// Calls Rubato GUI's local T3 bridge (`/rubato/peer/*`) so both Native Rubato (Pi) and AGY ACP
// sessions (leads and companions) can list linked machines, inspect capabilities, delegate tasks
// with automatic parent wake-up on completion, and read/message remote threads.
import { Type } from "typebox";
import { defineTool } from "../host-sdk.mjs";
import { importHarnessModule } from "../harness-root.mjs";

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

const linksParams = Type.Object({
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const capabilitiesParams = Type.Object({
	environmentId: optionalString("Target linked environment ID from peer_links (omit for this machine)."),
	search: optionalString("Optional search term to filter models."),
	threadId: optionalString("Optional local T3 thread ID."),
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
	model: optionalString("Optional model ID from peer_capabilities on the target machine."),
	providerInstanceId: optionalString("Optional provider instance ID from peer_capabilities on the target machine."),
	driverKind: optionalString("Optional driver kind from peer_capabilities on the target machine."),
	projectId: optionalString("Optional project ID on the target machine."),
	background: Type.Optional(Type.Boolean({
		description: "Run asynchronously and wake this agent automatically when the remote task finishes (default: true).",
	})),
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const statusParams = Type.Object({
	taskId: Type.String({ minLength: 1, maxLength: 512, description: "Delegated task ID returned by peer_delegate." }),
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const cancelParams = Type.Object({
	taskId: Type.String({ minLength: 1, maxLength: 512, description: "Delegated task ID returned by peer_delegate." }),
	reason: optionalString("Optional cancellation reason."),
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const readThreadParams = Type.Object({
	environmentId: optionalString("Linked environment ID where the thread lives (omit for this machine)."),
	remoteThreadId: Type.String({ minLength: 1, maxLength: 512, description: "Thread ID to read on the target machine." }),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "Maximum number of recent messages/items to read." })),
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const sendThreadParams = Type.Object({
	environmentId: optionalString("Linked environment ID where the thread lives (omit for this machine)."),
	remoteThreadId: Type.String({ minLength: 1, maxLength: 512, description: "Thread ID to message on the target machine." }),
	message: Type.String({ minLength: 1, maxLength: 32000, description: "Follow-up message or instruction for the remote thread." }),
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const projectsParams = Type.Object({
	environmentId: optionalString("Optional environment ID or label to filter projects (omit to list all connected machines, their projects, and current work-location/memory links)."),
	includeWorkLocations: Type.Optional(Type.Boolean({
		description: "Include all connected environments (including SSH WSL) and current work-location links from the desktop app (default: true).",
	})),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Optional max projects per page when querying a linked environment directly." })),
	cursor: Type.Optional(Type.Integer({ minimum: 0, description: "Optional pagination cursor." })),
	threadId: optionalString("Optional local T3 thread ID."),
}, { additionalProperties: false });

const workLocationParams = Type.Object({
	operation: Type.Optional(Type.Union([
		Type.Literal("link"),
		Type.Literal("create_project"),
		Type.Literal("reset"),
	], {
		description: "\"link\" (default): link a source project to a folder/project on another connected machine (auto-registering the remote folder, merging them in the sidebar, and syncing project + user memory automatically). \"create_project\": register a folder as a project on a machine without linking. \"reset\": unlink a project's work location and clear its shared memory route.",
	})),
	sourceEnvironmentId: optionalString("Source machine environmentId or label (defaults to the primary/local machine)."),
	sourceProjectId: optionalString("Source project ID from peer_projects (or pass sourceWorkspaceRoot)."),
	sourceWorkspaceRoot: optionalString("Absolute folder path of the source project (alternative to sourceProjectId)."),
	targetEnvironmentId: optionalString("Target machine environmentId or label (e.g. WY-DESKTOP or SSH WSL machine)."),
	targetProjectId: optionalString("Existing project ID on the target machine (alternative to targetWorkspaceRoot for operation=\"link\")."),
	targetWorkspaceRoot: optionalString("Absolute folder path on the target machine (e.g. /home/user/code/app or C:\\Users\\...\\app). Auto-registered if not yet a project."),
	targetTitle: optionalString("Optional display title when creating/registering the target project."),
	createWorkspaceRootIfMissing: Type.Optional(Type.Boolean({
		description: "Create the folder on disk if it does not exist yet (default: false; only registers an existing folder).",
	})),
	setAsDefault: Type.Optional(Type.Boolean({
		description: "Make the linked target machine the default work location for new chats (default: true).",
	})),
	threadId: optionalString("Optional local T3 thread ID."),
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

export function registerPeerTools(pi, { callBridge = callPeerBridge } = {}) {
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
				const sessionFile = typeof ctx?.sessionManager?.getSessionFile === "function"
					? ctx.sessionManager.getSessionFile()
					: undefined;
				const raw = transformParams ? transformParams(params ?? {}) : (params ?? {});
				const payload = sessionFile && !raw.threadId
					? { ...raw, sessionFile }
					: raw;
				const result = await callBridge(action, payload, { signal });
				return formatPeerResult(toolName, result);
			},
		}));
	};

	register(
		"peer_links",
		"links",
		"Peer Linked Environments",
		"List linked Rubato machines (for example a Windows desktop or Mac) and whether each machine is reachable. Call this first to get an environmentId, or call peer_projects to see all connected machines (including SSH WSL), projects, and work-location links. Then use peer_work_location to register/link a project with automatic memory sync, peer_delegate to start a task there, peer_task_status or peer_task_cancel to inspect or stop it, peer_thread_read or peer_thread_send to inspect or continue a remote thread, and peer_capabilities to check available models.",
		linksParams,
		{
			searchKeywords: ["peer", "linked", "machine", "device", "windows", "mac", "remote", "environment", "list"],
			annotations: { readOnlyHint: true },
		},
	);
	register(
		"peer_capabilities",
		"capabilities",
		"Peer Capabilities",
		"List available providers, models, and runtime modes on a linked Rubato machine before calling peer_delegate.",
		capabilitiesParams,
		{ searchKeywords: ["peer", "linked", "machine", "windows", "mac", "remote", "models", "providers", "capabilities"] },
	);
	register(
		"peer_delegate",
		"delegate",
		"Peer Delegate Task",
		"Delegate a task to a linked Rubato machine (e.g. Windows desktop or Mac). Launches a child agent there, returns taskId and remoteThreadId, and wakes this agent automatically when the result arrives. Check progress with peer_task_status, stop with peer_task_cancel, or follow up via peer_thread_read / peer_thread_send.",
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
		"List connected machines (local, linked Rubato machines, and SSH WSL), their projects with IDs and folder paths, and current work-location/memory links. Call this before peer_work_location or peer_delegate when you need a projectId or environmentId.",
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
		"Register a project folder on a connected machine, link a source project to a remote folder/project so it shares the sidebar entry and automatically syncs project + user memory across both machines, or reset an existing work-location link — without GUI clicks.",
		workLocationParams,
		{
			transformParams: (p) => ({ operation: "link", ...p }),
			searchKeywords: ["peer", "linked", "machine", "windows", "mac", "wsl", "ssh", "remote", "project", "register", "create", "add", "work", "location", "link", "memory", "sync", "share"],
		},
	);
}
