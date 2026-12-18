#!/usr/bin/env node
import { control } from "./control/index.mjs";
import { hydrateBundleEnv } from "./rubato-onboard.mjs";

const usage = `rubato-control show [domain] [JSON | --stdin]
rubato-control change <domain> <operation> [JSON | --stdin]
rubato-control doctor
Results are JSON. Never put credentials on the command line. Use --stdin or
{"$env":"VAR"} / {"$file":"/private/file"} in place of a secret value.`;

async function main() {
  const [action = "show", ...args] = process.argv.slice(2).filter(arg => arg !== "--json");
  if (["-h", "--help", "help"].includes(action)) return console.log(usage);
  const domain = action === "doctor" ? undefined : args.shift();
  const operation = action === "change" ? args.shift() : undefined;
  if (args.length > 1 || (action === "doctor" && args.length)) throw new Error(usage);
  let raw = args[0];
  if (raw === "--stdin") {
    raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) raw += chunk;
  }
  let input;
  try { input = raw === undefined ? {} : JSON.parse(raw); }
  catch { throw new Error("Provide a JSON object as input."); }
  const output = await control({ action, domain, operation, input }, { env: hydrateBundleEnv() });
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

main().catch(error => {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 1;
});
