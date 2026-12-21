const packageName = "@earendil-works/pi-coding-agent";
import { PI_VERSION as version } from "../../pi-version.mjs";

// These hashes identify the selected stock Pi files.  Runtime staging refuses
// to apply this feature when a different package build is present.
const hashes = {
  "dist/core/agent-session-services.js": "da0600af052473518c210f548e6aa3cbb5d193f6f9f7ca5660970b498039dc3b",
  "dist/core/agent-session-services.d.ts": "ab5dac8701f02587db54abc27d119ea44ebd3708f235d5daf8293abd7b2ea71e",
  "dist/main.js": "4351b7e992e1b55f41c8bfcdb155d7436b3e12db9cad4d0f5e3f8d022f220c43",
  "dist/main.d.ts": "d453efb8ec8cd64f53ced057ed3c92b1adbb4505fd6f3b3a5b80570e334b4983",
};

function once(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) >= 0) {
    throw new Error(`runtime-factories patch anchor mismatch: ${before}`);
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

// The CLI and a shared host must use the SAME project trust, model selection,
// settings and resource bootstrap. Move the stock closure; do not copy its
// policy into a second SDK-only implementation.
function extractCliRuntimeFactory(source) {
  const start = source.indexOf("    const trustStore = new ProjectTrustStore(agentDir);");
  const end = source.indexOf('    time("createRuntime");', start);
  if (start < 0 || end < 0 || source.includes("export function createCliRuntimeFactory(")) throw new Error("runtime-factories factory extraction anchor mismatch");
  const original = source.slice(start, end);
  const selection = `    const sessionCwd = sessionManager.getCwd();
    const autoTrustOnReloadCwd = parsed.projectTrustOverride === undefined && !hasTrustRequiringProjectResources(sessionCwd)
        ? sessionCwd
        : undefined;
`;
  const body = once(once(original, selection, ""), 'createExtensionFactories: options?.createExtensionFactories,', 'createExtensionFactories,');
  const replacement = `${selection}    const createRuntime = createCliRuntimeFactory({
        cwd, agentDir, parsed, appMode, startupSettingsManager, extensionFactories, options,
    });
`;
  const declaration = `export function createCliRuntimeFactory({ cwd, agentDir, parsed, appMode, startupSettingsManager, extensionFactories = builtInExtensions, options }) {
    const createExtensionFactories = options?.createExtensionFactories;
${body}    createRuntime.stopInstallAnnouncements = () => { announcePackageInstalls = false; };
    return createRuntime;
}

`;
  let next = source.slice(0, start) + replacement + source.slice(end);
  next = once(next, "        announcePackageInstalls = false;", "        createRuntime.stopInstallAnnouncements();");
  return once(next, "export async function main(", declaration + "export async function main(");
}

const transforms = {
  "dist/core/agent-session-services.js": (source) => {
    const marker = `    const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);`;
    const insertion = `${marker}
    const resourceLoaderOptions = options.resourceLoaderOptions ?? {};
    const dynamicExtensionFactories = options.createExtensionFactories === undefined
        ? []
        : await options.createExtensionFactories({ cwd, agentDir, settingsManager, modelRuntime });
    if (!Array.isArray(dynamicExtensionFactories)) {
        throw new TypeError("createExtensionFactories must return an array");
    }
    const extensionFactories = [
        ...(resourceLoaderOptions.extensionFactories ?? []),
        ...dynamicExtensionFactories,
    ];`;
    let next = once(source, marker, insertion);
    return once(next,
      `    const resourceLoader = new DefaultResourceLoader({
        ...(options.resourceLoaderOptions ?? {}),
        cwd,
        agentDir,
        settingsManager,
    });`,
      `    const resourceLoader = new DefaultResourceLoader({
        ...resourceLoaderOptions,
        extensionFactories,
        cwd,
        agentDir,
        settingsManager,
    });`);
  },
  "dist/core/agent-session-services.d.ts": (source) => {
    let next = once(source,
      'import type { SessionStartEvent, ToolDefinition } from "./extensions/index.ts";',
      'import type { InlineExtension, SessionStartEvent, ToolDefinition } from "./extensions/index.ts";');
    next = once(next,
      "export interface CreateAgentSessionServicesOptions {",
      `export type CreateExtensionFactories = (context: {
    cwd: string;
    agentDir: string;
    settingsManager: SettingsManager;
    modelRuntime: ModelRuntime;
}) => InlineExtension[] | Promise<InlineExtension[]>;
export interface CreateAgentSessionServicesOptions {`);
    return once(next,
      "    modelRuntimeSignal?: AbortSignal;",
      "    modelRuntimeSignal?: AbortSignal;\n    createExtensionFactories?: CreateExtensionFactories;");
  },
  "dist/main.js": (source) => extractCliRuntimeFactory(once(source,
    `            modelRuntimeSignal: AbortSignal.timeout(15_000),`,
    `            modelRuntimeSignal: AbortSignal.timeout(15_000),
            createExtensionFactories: options?.createExtensionFactories,`)),
  "dist/main.d.ts": (source) => {
    let next = once(source,
      'import type { InlineExtension } from "./core/extensions/types.ts";',
      'import type { InlineExtension } from "./core/extensions/types.ts";\nimport type { CreateExtensionFactories } from "./core/agent-session-services.ts";');
    next = once(next,
      "    extensionFactories?: InlineExtension[];",
      "    extensionFactories?: InlineExtension[];\n    createExtensionFactories?: CreateExtensionFactories;");
    return once(next, "export declare function main(", `export declare function createCliRuntimeFactory(context: {
    cwd: string;
    agentDir: string;
    parsed: Args;
    appMode: "interactive" | "rpc" | "print";
    startupSettingsManager: SettingsManager;
    extensionFactories?: InlineExtension[];
    options?: MainOptions;
}): import("./core/agent-session-runtime.ts").CreateAgentSessionRuntimeFactory;
export declare function main(`);
  },
};

export const patches = Object.entries(transforms).map(([path, apply]) => ({
  id: path,
  packageName,
  version,
  path,
  preimageSha256: hashes[path],
  apply,
}));
