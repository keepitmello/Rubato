import { fileURLToPath } from "node:url";

const packageName = "@earendil-works/pi-coding-agent";
import { PI_VERSION as version } from "../../pi-version.mjs";
const hashes = {
  "dist/core/extensions/loader.js": "2e70ac3372a837139221b994a99e8430e5ef36efc3dc3b8d21de1fe186bbc461",
  "dist/core/extensions/types.d.ts": "958b9595c7555235c5714db02291fe18f1c415754077e240aebd55799fd79f29",
  "dist/core/extensions/runner.js": "814277a2f35bb22bb950a5b73a61958936f790a2d6c2ad51cf94b6f73252649b",
  "dist/core/extensions/runner.d.ts": "70d49293940ade7d2f4372279fd9844a069eab0c4bc95461a88e57068f82fef9",
  "dist/modes/rpc/rpc-mode.js": "ac22c3fc51f351427a575a703706bc72a191271d736fdd213c55a7e4ca50e20e",
  "dist/modes/rpc/rpc-types.d.ts": "68b6dc2e47a3969c09c961a40d0462473407b6786f3bd02715fa035e816e2af1",
  "dist/modes/print-mode.js": "8cb15a868520ecc391c2ff426ff10fc992949cf402db6bfd739878afe02298ad",
};
function once(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) >= 0) throw new Error(`extension-rpc patch anchor mismatch: ${before}`);
  return source.slice(0, index) + after + source.slice(index + before.length);
}
const transforms = {
  "dist/core/extensions/loader.js": (source) =>
    `import { createExtensionRpc } from "../../rubato-features/extension-rpc/runtime.mjs";\n` +
    once(source, "        events: {", "        rpc: createExtensionRpc(extension, assertActive, eventBus),\n        events: {"),
  "dist/core/extensions/types.d.ts": (source) => {
    let next = once(source, "export interface ExtensionAPI {", `export interface ExtensionAPI {
    readonly rpc: {
        emit(name: string, data?: unknown): void;
        handle(name: string, handler: (data: unknown) => unknown | Promise<unknown>): void;
    };`);
    return once(next, "export interface Extension {", "export interface Extension {\n    rpcHandlers?: Map<string, (data: unknown) => unknown | Promise<unknown>>;");
  },
  "dist/core/extensions/runner.js": (source) =>
    `import { collectPendingWork, requestExtensionRpc } from "../../rubato-features/extension-rpc/runtime.mjs";\n` +
    once(source, "    getCommand(name) {", `    requestRpc(name, data) {
        return requestExtensionRpc(this.extensions, () => this.assertActive(), name, data);
    }
    pendingWork() {
        return collectPendingWork(this.extensions, () => this.assertActive());
    }
    getCommand(name) {`),
  "dist/core/extensions/runner.d.ts": (source) => once(source, "    getCommand(name: string): ResolvedCommand | undefined;",
    "    requestRpc(name: string, data?: unknown): Promise<unknown>;\n    pendingWork(): Promise<{ active: number; undelivered: number }>;\n    getCommand(name: string): ResolvedCommand | undefined;"),
  "dist/modes/rpc/rpc-mode.js": (source) => {
    let next = `import { EXTENSION_RPC_CHANNEL } from "../../rubato-features/extension-rpc/runtime.mjs";\n${source}`;
    next = once(next, "    let unsubscribeBackpressure;", "    let unsubscribeBackpressure;\n    let unsubscribeExtensionRpc;");
    next = once(next, "        session = runtimeHost.session;", `        session = runtimeHost.session;
        unsubscribeExtensionRpc?.();
        unsubscribeExtensionRpc = session.resourceLoader.eventBus.on(EXTENSION_RPC_CHANNEL, ({ name, data }) => {
            output({ type: "extension_event", name, data });
        });`);
    // Stock now rebinds only through runtimeHost.setRebindSession.
    next = once(next, "            default: {\n                const unknownCommand = command;", `            case "extension_request": {
                const data = await session.extensionRunner.requestRpc(command.name, command.data);
                return success(id, "extension_request", data);
            }
            default: {
                const unknownCommand = command;`);
    return once(next, "        await runtimeHost.dispose();\n        detachInput();", "        unsubscribeExtensionRpc?.();\n        await runtimeHost.dispose();\n        detachInput();");
  },
  // A one-shot run stays until the session is idle with no `*.pending-work` left (runtime.mjs).
  "dist/modes/print-mode.js": (source) =>
    `import { holdForPendingWork } from "../rubato-features/extension-rpc/runtime.mjs";\n` +
    once(source, "        for (const message of messages) {\n            await session.prompt(message);\n        }\n",
      "        for (const message of messages) {\n            await session.prompt(message);\n        }\n        await holdForPendingWork(() => session);\n"),
  "dist/modes/rpc/rpc-types.d.ts": (source) => {
    let next = once(source, "export type RpcCommand = {", `export type RpcCommand = {
    id?: string;
    type: "extension_request";
    name: string;
    data?: unknown;
} | {`);
    return once(next, "export type RpcResponse = {", `export interface ExtensionRpcEvent {
    type: "extension_event";
    name: string;
    data?: unknown;
}
export type RpcResponse = {
    id?: string;
    type: "response";
    command: "extension_request";
    success: true;
    data?: unknown;
} | {`);
  },
};
export const patches = Object.entries(transforms).map(([path, apply]) => ({
  id: path, packageName, version, path, preimageSha256: hashes[path], apply,
}));
export const files = [{ packageName, version, path: "dist/rubato-features/extension-rpc/runtime.mjs",
  sourcePath: fileURLToPath(new URL("./runtime.mjs", import.meta.url)) }];
