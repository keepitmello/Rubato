import { describe, expect, it } from "vite-plus/test";

import { extractArgvTokens, isInternalAgentProcess } from "./RubatoPortScannerFilter.ts";

describe("RubatoPortScannerFilter", () => {
  it("hides agy acp and its language server even when spawned behind a wrapper", () => {
    expect(
      isInternalAgentProcess(
        "/Users/wy/.local/bin/agy acp --sandbox --agent rubato-lead HOME=/Users/wy T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/Users/wy/.rubato/agy_acp_server.par --port 56617 T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/Users/wy/.gemini/bin/language_server_macos_arm --random_port T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
  });

  it("hides Rubato approval, MCP, and T3 ACP bridge node processes", () => {
    expect(
      isInternalAgentProcess(
        "/Applications/Rubato.app/Contents/MacOS/Rubato /Users/wy/rubato/harness/t3-integration/agy-acp-approval.mjs /Users/wy/.local/bin/agy acp T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/opt/homebrew/bin/node /Users/wy/rubato/harness/t3-integration/agy-mcp-server.mjs T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/opt/homebrew/bin/node /Users/wy/rubato/harness/t3-integration/agy-mcp-daemon.mjs --agent-dir /Users/wy/.rubato-pi/agent",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/opt/homebrew/bin/node /Applications/Rubato.app/dist/index.mjs acp-mcp-bridge T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/Applications/Rubato.app/Contents/MacOS/Rubato /Applications/Rubato.app/Contents/Resources/rubato/engine/pi/rubato-features/child-runtime/child-rpc-entry.mjs --no-extensions T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
    expect(
      isInternalAgentProcess(
        "/Applications/Rubato.app/Contents/MacOS/Rubato /Applications/Rubato.app/Contents/Resources/rubato/harness/pi-server/src/rpc-worker.mjs T3CODE_THREAD_ID=t1",
      ),
    ).toBe(true);
  });

  it("keeps user-started dev servers visible even when they inherit AGY env vars", () => {
    expect(
      isInternalAgentProcess(
        "node server.js PATH=/usr/bin RUBATO_AGY_APPROVAL_URL=http://127.0.0.1:56855/form T3CODE_THREAD_ID=t1",
      ),
    ).toBe(false);
    expect(
      isInternalAgentProcess(
        "/opt/homebrew/bin/node /Users/wy/app/node_modules/.bin/vite --port 5173 T3CODE_THREAD_ID=t1",
      ),
    ).toBe(false);
    expect(
      isInternalAgentProcess(
        "python3 -m http.server 8000 T3CODE_THREAD_ID=t1",
      ),
    ).toBe(false);
    expect(
      isInternalAgentProcess(
        "node /user/app/rpc-worker.mjs --port 3000 T3CODE_THREAD_ID=t1",
      ),
    ).toBe(false);
    expect(
      isInternalAgentProcess(
        "node /user/app/node_modules/vite/bin/vite.js --config /user/app/rpc-worker.mjs T3CODE_THREAD_ID=t1",
      ),
    ).toBe(false);
  });

  it("handles Linux /proc/<pid>/cmdline NUL-delimited argv", () => {
    expect(extractArgvTokens("/usr/local/bin/agy\0acp\0--sandbox\0")).toEqual([
      "/usr/local/bin/agy",
      "acp",
      "--sandbox",
    ]);
    expect(isInternalAgentProcess("/usr/local/bin/agy\0acp\0--sandbox\0")).toBe(true);
    expect(isInternalAgentProcess("/usr/bin/node\0server.js\0")).toBe(false);
  });
});
