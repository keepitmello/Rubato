import { importHarnessModule } from "../harness-root.mjs";

export async function callBrowserRelay(input, signal, env = process.env) {
	const client = await importHarnessModule("t3-integration/src/device-client.mjs", { env });
	if (!client) throw new Error("Browser relay requires the local Rubato server.");
	const deadline = AbortSignal.timeout(input.action === "cancel" ? 100_000 : 25_000);
	const result = await client.callLocalT3Bridge("/rubato/browser-relay/forward", input, {
		bridgePath: client.defaultBridgePath(env),
		fetchImpl(url, init) {
			if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/rubato\/browser-relay\/forward$/.test(url)) {
				throw new Error("Invalid local bridge address.");
			}
			return fetch(url, { ...init, redirect: "error" });
		},
		signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
	});
	if (!result.ok) throw new Error(result.error);
	return result.data;
}

export async function discoverBrowserPeer(remotePeer, call = callBrowserRelay, signal) {
	const hint = `No reachable browser peer${remotePeer ? ` (${remotePeer})` : ""}. Link a desktop with full access and install ego-browser or Aside there.`;
	let peers;
	try {
		({ peers } = await call({ action: "discover", environmentId: remotePeer }, signal));
	} catch (error) {
		throw new Error(`${hint} ${error.message}`);
	}
	const peer = peers?.find(item => (!remotePeer || item.environmentId === remotePeer)
		&& item.environmentId && ["ego", "aside"].includes(item.backend));
	if (!peer) throw new Error(hint);
	return { peer, peers };
}
