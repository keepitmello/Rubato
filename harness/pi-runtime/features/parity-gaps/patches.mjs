import { fileURLToPath } from "node:url";

const PI_AI = "@earendil-works/pi-ai";
const AGENT = "@earendil-works/pi-coding-agent";
import { PI_VERSION as VERSION } from "../../pi-version.mjs";

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[parity-gaps:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[parity-gaps:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

export function patchOverflow(source) {
  let next = replaceOnce(
    source,
    "    /token limit exceeded/i, // Generic fallback",
    "    /token limit exceeded/i, // Generic fallback\n    /conversation is too long/i, // ChatGPT / Codex backend\n    /please try a shorter message/i, // ChatGPT / Codex backend\n    /requested context length is too (?:large|long)/i, // ChatGPT / Codex backend",
    "overflow-codex-patterns",
  );
  return replaceOnce(
    next,
    "    // Case 2: Silent overflow (z.ai style) - successful but usage exceeds context\n    if (contextWindow && message.stopReason === \"stop\") {\n        const inputTokens = message.usage.input + message.usage.cacheRead;\n        if (inputTokens > contextWindow) {\n            return true;\n        }\n    }\n",
    "    // Case 2: Silent overflow (z.ai style) — successful but uncached input exceeds context.\n    // Cursor bills cacheRead far above the live prompt; a successful turn already fitted\n    // the window, so cacheRead-only overrun is billing noise, not overflow.\n    if (contextWindow && message.stopReason === \"stop\") {\n        const inputTokens = message.usage.input ?? 0;\n        if (inputTokens > contextWindow) {\n            return true;\n        }\n    }\n",
    "overflow-silent-cacheRead",
  );
}

export function patchGoogleSharedInputGuard(source) {
  return replaceOnce(
    source,
    "            const imageContent = model.input.includes(\"image\")",
    "            const imageContent = model.input?.includes(\"image\")",
    "google-input-guard",
  );
}

export function patchPromptCacheTtl(source) {
  return replaceOnce(
    source,
    "    if (cacheRetention === \"long\" && compat.supportsLongCacheRetention)\n        return { ttl: \"30m\" };\n    return undefined;",
    "    if (cacheRetention === \"long\" && compat.supportsLongCacheRetention)\n        return { ttl: \"30m\" };\n    return { ttl: \"30m\" };",
    "prompt-cache-short-30m",
  );
}

// Stock treats every assistant block that is not text or thinking as a tool call. A
// provider-native block (an Anthropic server compaction, a server tool use) has no `name`, so
// estimating a turn that still holds one threw "reading 'length'" before every request: an
// aborted answer that kept its server compaction block locked its session (2026-10-26).
export function patchEstimateProviderNative(source) {
  return replaceOnce(
    source,
    "        else {\n            chars += block.name.length + safeJsonStringify(block.arguments).length;\n        }\n",
    "        else if (block.type === \"toolCall\") {\n            chars += block.name.length + safeJsonStringify(block.arguments).length;\n        }\n        else {\n            chars += safeJsonStringify(block.raw ?? block).length;\n        }\n",
    "estimate-provider-native",
  );
}

export function patchAuthStorage(source) {
  let next = replaceOnce(
    source,
    "import { setTimeout as sleep } from \"timers/promises\";\n",
    "import { randomUUID } from \"crypto\";\nimport { setTimeout as sleep } from \"timers/promises\";\n",
    "auth-crypto",
  );
  next = replaceOnce(
    next,
    "import { existsSync, mkdirSync, readFileSync, writeFileSync } from \"fs\";",
    "import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync, chmodSync } from \"fs\";",
    "auth-fs",
  );
  next = replaceOnce(
    next,
    "const AUTH_FILE_WRITE_OPTIONS = { encoding: \"utf-8\", mode: 0o600 };\nlet sharedAuthFileReadState;",
    `const AUTH_FILE_WRITE_OPTIONS = { encoding: "utf-8", mode: 0o600 };
function atomicWriteAuthFileSync(authPath, contents) {
    const tempPath = join(dirname(authPath), \`.auth.json.\${process.pid}.\${randomUUID()}.tmp\`);
    let fd;
    try {
        fd = openSync(tempPath, "wx", 0o600);
        const payload = Buffer.from(contents, "utf-8");
        let written = 0;
        while (written < payload.length) {
            const count = writeSync(fd, payload, written, payload.length - written);
            if (!(count > 0)) {
                throw new Error(\`auth storage write stalled after \${written} of \${payload.length} bytes\`);
            }
            written += count;
        }
        fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
        chmodSync(tempPath, 0o600);
        renameSync(tempPath, authPath);
    }
    catch (error) {
        if (fd !== undefined) {
            try { closeSync(fd); } catch {}
        }
        try { if (existsSync(tempPath)) unlinkSync(tempPath); } catch {}
        throw error;
    }
    try {
        const dirFd = openSync(dirname(authPath), "r");
        try { fsyncSync(dirFd); }
        finally { closeSync(dirFd); }
    }
    catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
        const unsupported = process.platform === "win32" && (code === "EPERM" || code === "EISDIR" || code === "EACCES");
        if (!unsupported) {
            const reason = error instanceof Error ? error.message : String(error);
            const failure = new Error(\`auth storage replaced \${authPath} but could not fsync its directory: \${reason}\`);
            failure.cause = error;
            failure.authFileReplaced = true;
            throw failure;
        }
    }
}
let sharedAuthFileReadState;`,
    "auth-helper",
  );
  next = replaceOnce(
    next,
    "            writeFileSync(this.authPath, \"{}\", AUTH_FILE_WRITE_OPTIONS);",
    "            atomicWriteAuthFileSync(this.authPath, \"{}\");",
    "auth-empty",
  );
  next = replaceOnce(
    next,
    "            if (next !== undefined) {\n                writeFileSync(this.authPath, next, AUTH_FILE_WRITE_OPTIONS);\n            }\n            return result;",
    "            if (next !== undefined) {\n                atomicWriteAuthFileSync(this.authPath, next);\n            }\n            return result;",
    "auth-sync",
  );
  return replaceOnce(
    next,
    "            if (next !== undefined) {\n                writeFileSync(this.authPath, next, AUTH_FILE_WRITE_OPTIONS);\n            }",
    "            if (next !== undefined) {\n                atomicWriteAuthFileSync(this.authPath, next);\n            }",
    "auth-async",
  );
}

export function patchToolDescriptions(source) {
  let next = replaceOnce(
    source,
    "/** Wrap a ToolDefinition into an AgentTool for the core runtime. */\nexport function wrapToolDefinition",
    "import { slimToolDescription } from \"../../rubato-features/parity-gaps/slim.mjs\";\n\n/** Wrap a ToolDefinition into an AgentTool for the core runtime. */\nexport function wrapToolDefinition",
    "slim-import",
  );
  return replaceOnce(
    next,
    "        description: definition.description,\n",
    "        description: slimToolDescription(definition.name, definition.description),\n",
    "slim-wrap",
  );
}

export function patchAgentSessionToolDescriptions(source) {
  let next = replaceOnce(
    source,
    "import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from \"./auth-guidance.js\";\n",
    "import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from \"./auth-guidance.js\";\nimport { slimToolDescription } from \"../rubato-features/parity-gaps/slim.mjs\";\n",
    "agent-session-slim-import",
  );
  return replaceOnce(
    next,
    "description: definition.description,",
    "description: slimToolDescription(definition.name, definition.description),",
    "agent-session-slim-getAllTools",
  );
}

function patch(id, packageName, path, preimageSha256, apply) {
  return Object.freeze({ id, packageName, version: VERSION, path, preimageSha256, apply });
}

export const patches = Object.freeze([
  patch("overflow", PI_AI, "dist/utils/overflow.js", "5c83a55c8ab1c9a8234f8be07a5d2c686df6f4245115937b4352a088e5eac789", patchOverflow),
  patch("google-input-guard", PI_AI, "dist/api/google-shared.js", "0d621e846d7a06ae2079ce0627591083111e7c6b0d6610d4f9d1271d6af68a08", patchGoogleSharedInputGuard),
  patch("prompt-cache-ttl", PI_AI, "dist/api/openai-responses.js", "14abe6fe44bc6b40268c44c6d7372ae46bb23662db95be8b28d3d0cb905636dd", patchPromptCacheTtl),
  patch("estimate-provider-native", PI_AI, "dist/utils/estimate.js", "b5b606011ab0dce2a5db309dd812c9b8ddd0bbcbc9416de699fb9cd087cc84d6", patchEstimateProviderNative),
  patch("auth-storage", AGENT, "dist/core/auth-storage.js", "6c6f5ea4f2ed7e4aa8320258a5de52059df276fea1e50ed51a807b3dd3bfd412", patchAuthStorage),
  patch("tool-descriptions", AGENT, "dist/core/tools/tool-definition-wrapper.js", "02fe785c52294d14216605d40d5592ac2accd1a3125891523e2a6c87feb5810c", patchToolDescriptions),
  patch("agent-session-tool-descriptions", AGENT, "dist/core/agent-session.js", "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f", patchAgentSessionToolDescriptions),
]);

export const files = Object.freeze([
  Object.freeze({
    packageName: AGENT,
    version: VERSION,
    path: "dist/rubato-features/parity-gaps/slim.mjs",
    sourcePath: fileURLToPath(new URL("./slim.mjs", import.meta.url)),
  }),
]);
