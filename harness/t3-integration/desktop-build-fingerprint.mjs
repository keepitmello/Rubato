// prepare_sources has applied the pin and written the hashes of the effective T3
// files. Fingerprint those outputs, not the paths/contents of their edit scripts:
// even mobile/ edits can change the server or the shared package, but the three
// desktop build steps do not consume the phone application's src directory.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [t3, assets, pin] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(join(t3, ".rubato-pi-overlay.json"), "utf8"));
if (manifest.version !== 1 || manifest.upstreamCommit !== pin) throw new Error("Unexpected T3 overlay manifest");
const hash = createHash("sha256");
const add = (entry) => hash.update(JSON.stringify(entry) + "\n");
add(pin);
for (const name of Object.keys(manifest.files).sort()) {
  if (!name.startsWith("apps/mobile/src/")) add([name, manifest.files[name].installedHash]);
}
// prepare_sources also copies these outside the overlay manifest.
for (const name of ["Rubato.png", "Rubato.icns", "Rubato.ico", ...readdirSync(join(assets, "web")).sort().map(file => `web/${file}`)]) {
  add([name, createHash("sha256").update(readFileSync(join(assets, name))).digest("hex")]);
}
console.log(hash.digest("hex"));
