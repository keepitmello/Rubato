import { importHarnessModule } from "../harness-root.mjs";

export async function callPeerWorker(input, signal, env = process.env) {
	const client = await importHarnessModule("t3-integration/src/device-client.mjs", { env });
	if (!client) throw new Error("Worker execution requires the local Rubato server.");
	const deadline = AbortSignal.timeout(input.action === "cancel" ? 100_000 : 25_000);
	const result = await client.callLocalT3Bridge("/rubato/peer-worker/forward", input, {
		bridgePath: client.defaultBridgePath(env),
		fetchImpl(url, init) {
			if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/rubato\/peer-worker\/forward$/.test(url)) {
				throw new Error("Invalid local bridge address.");
			}
			return fetch(url, { ...init, redirect: "error" });
		},
		signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
	});
	if (!result.ok) throw new Error(result.error);
	return result.data;
}

export async function discoverWorker(name, descriptor, call, signal) {
	const { peers } = await call({ action: "discover" }, signal);
	const peer = peers?.find(item => item.environmentId && typeof item.capabilities?.[name] === "string");
	if (!peer) throw new Error(`${name} requires ${descriptor.needs}. No available machine has it.`);
	return { environmentId: peer.environmentId, backend: peer.capabilities[name] };
}
