import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveBunExecutable } from "../rubato-memory-cli.mjs";

function config(ctx, operation, input) {
  const bundled = fileURLToPath(new URL("config-worker.bundled.mjs", import.meta.url));
  const installed = existsSync(bundled);
  const binary = installed ? process.execPath : resolveBunExecutable({ env: ctx.env });
  if (!binary) throw new Error("Bun is required for config in a source checkout.");
  const script = installed ? bundled : fileURLToPath(new URL("config-worker.ts", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = execFile(binary, [script], {
      env: { ...ctx.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true,
      timeout: 15_000, maxBuffer: 8 * 1024 * 1024, signal: ctx.signal,
    }, (error, stdout) => {
      if (error) return reject(new Error("Config worker failed to run."));
      try {
        const result = JSON.parse(stdout);
        if (result.error) return reject(new Error(result.error));
        resolve(result);
      } catch { reject(new Error("Invalid config worker result.")); }
    });
    child.stdin.on("error", () => {}); // execFile reports startup/exit failures.
    child.stdin.end(JSON.stringify({ home: ctx.home, cwd: ctx.cwd, operation, input }));
  });
}

export const domains = {
  config: {
    description: "Rubato JSONC user settings or {scope:'project'} for this workspace. Show returns the live config-core JSON Schema, including nested choices. Use auth for credentials.",
    operations: {
      set: "Set {path:['memory','search','enabled'],value:true,scope?:'user'|'project'}. Replace arrays as a whole.",
      reset: "Remove {path:[...],scope?} to restore inherited defaults.",
    },
    show: (ctx, input) => config(ctx, null, input),
    change: config,
  },
};
