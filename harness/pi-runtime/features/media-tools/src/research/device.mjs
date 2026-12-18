// Deferred simulator/emulator tools (`exposure: "search"` -> zero idle token cost).
// Calls Rubato GUI's local T3 bridge (`/rubato/device/*`) so simulators open directly
// inside the right-hand Device panel in both Rubato native and AGY ACP sessions.
import { Type } from "typebox";
import { defineTool } from "../host-sdk.mjs";
import { importHarnessModule } from "../harness-root.mjs";
let cachedCallDeviceBridge;
async function callDeviceBridge(...args) {
	if (cachedCallDeviceBridge === undefined) {
		try {
			const mod = await importHarnessModule("t3-integration/src/device-client.mjs");
			cachedCallDeviceBridge = typeof mod?.callDeviceBridge === "function" ? mod.callDeviceBridge : null;
		} catch {
			cachedCallDeviceBridge = null;
		}
	}
	if (!cachedCallDeviceBridge) {
		throw new Error("Device bridge is unavailable in standalone engine mode.");
	}
	return cachedCallDeviceBridge(...args);
}

const optionalString = (description) => Type.Optional(Type.String({ minLength: 1, maxLength: 512, description }));

const listParams = Type.Object({
	hostId: optionalString("Optional device host ID to filter by."),
	threadId: optionalString("Optional T3 thread ID."),
}, { additionalProperties: false });

const openParams = Type.Object({
	deviceId: optionalString("Device ID from device_list."),
	hostId: optionalString("Host ID from device_list."),
	platform: Type.Optional(Type.Union([Type.Literal("ios"), Type.Literal("android")], {
		description: "Required when omitting deviceId and both iOS and Android simulators exist.",
	})),
	threadId: optionalString("Optional T3 thread ID."),
}, { additionalProperties: false });

const screenshotParams = Type.Object({
	deviceId: optionalString("Optional open device ID."),
	hostId: optionalString("Optional open device host ID."),
	threadId: optionalString("Optional T3 thread ID."),
}, { additionalProperties: false });

const closeParams = Type.Object({
	deviceId: optionalString("Optional open device ID."),
	hostId: optionalString("Optional open device host ID."),
	shutdown: Type.Optional(Type.Boolean({ description: "Also power off the simulator/emulator (default: false)." })),
	threadId: optionalString("Optional T3 thread ID."),
}, { additionalProperties: false });

function formatResult(action, result) {
	if (!result.ok) {
		return {
			content: [{ type: "text", text: `device_${action} failed: ${result.error}` }],
			details: { action, ...result },
			isError: true,
		};
	}
	const data = result.data ?? {};
	if (action === "open" && typeof data.quickStart === "string") {
		const summary = [
			`Opened ${data.device?.name ?? data.device?.id ?? "device"} in the Rubato GUI Device panel.`,
			"",
			data.quickStart,
		].join("\n");
		return { content: [{ type: "text", text: summary }], details: data };
	}
	if (action === "screenshot" && typeof data.path === "string") {
		return {
			content: [{ type: "text", text: `Saved device screenshot to ${data.path} (${data.width}x${data.height}).` }],
			details: data,
		};
	}
	return {
		content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
		details: data,
	};
}

export function registerDeviceTools(pi, { callBridge = callDeviceBridge } = {}) {
	const register = (action, label, description, parameters) => {
		pi.registerTool(defineTool({
			name: `device_${action}`,
			label,
			description,
			parameters,
			exposure: "search",
			async execute(_toolCallId, params, signal) {
				const result = await callBridge(action, params ?? {}, { signal });
				return formatResult(action, result);
			},
		}));
	};

	register(
		"list",
		"Device List",
		"List available iOS Simulators and Android Emulators on Rubato GUI's Device panel hosts, and which devices are currently open.",
		listParams,
	);
	register(
		"open",
		"Device Open",
		"Boot (if needed) and open an iOS Simulator or Android Emulator in Rubato GUI's right-hand Device panel, returning the bound agent-device CLI command.",
		openParams,
	);
	register(
		"screenshot",
		"Device Screenshot",
		"Capture a PNG screenshot of the open simulator/emulator in Rubato GUI's Device panel and save it to a local path.",
		screenshotParams,
	);
	register(
		"close",
		"Device Close",
		"Remove an open simulator/emulator from Rubato GUI's Device panel (optionally shutting it down).",
		closeParams,
	);
}
