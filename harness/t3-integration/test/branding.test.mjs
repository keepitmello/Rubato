import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyRubatoBrandIcons } from "../packaging/build-desktop-release.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const integrationRoot = path.resolve(here, "..");
const repoRoot = path.resolve(integrationRoot, "../..");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

test("rubatoI18n.ko.json values contain zero 'T3 Code' mentions", async () => {
  const dictPath = path.join(integrationRoot, "overlay/packages/shared/src/rubatoI18n.ko.json");
  const dict = JSON.parse(await readFile(dictPath, "utf8"));
  const leaks = [];
  for (const [k, v] of Object.entries(dict.exact ?? {})) {
    if (typeof v === "string" && v.includes("T3 Code")) leaks.push(`exact[${k}]: ${v}`);
  }
  for (const [k, v] of dict.templates ?? []) {
    if (typeof v === "string" && v.includes("T3 Code")) leaks.push(`template[${k}]: ${v}`);
  }
  assert.deepEqual(leaks, []);
});

test("applyRubatoBrandIcons copies splash, PWA, macOS, and Windows icons into the T3 tree", async () => {
  const fakeT3 = await mkdtemp(path.join(tmpdir(), "rubato-brand-icons-"));
  try {
    await mkdir(path.join(fakeT3, "apps/web/public"), { recursive: true });
    await mkdir(path.join(fakeT3, "assets/prod"), { recursive: true });
    await mkdir(path.join(fakeT3, "assets/dev"), { recursive: true });
    await writeFile(path.join(fakeT3, "apps/web/public/apple-touch-icon.png"), "upstream-t3-splash");
    await writeFile(path.join(fakeT3, "apps/web/public/icon-192x192.png"), "upstream-192");
    await writeFile(path.join(fakeT3, "apps/web/public/icon-512x512.png"), "upstream-512");
    await writeFile(path.join(fakeT3, "assets/prod/black-macos-1024.png"), "upstream-mac");
    await writeFile(path.join(fakeT3, "assets/prod/black-universal-1024.png"), "upstream-uni");
    await writeFile(path.join(fakeT3, "assets/prod/prod-windows.ico"), "upstream-win-prod");
    await writeFile(path.join(fakeT3, "assets/dev/dev-windows.ico"), "upstream-win-dev");

    await applyRubatoBrandIcons(repoRoot, fakeT3);

    for (const file of ["apple-touch-icon.png", "icon-192x192.png", "icon-512x512.png", "favicon.ico"]) {
      const expected = await readFile(path.join(integrationRoot, "assets/web", file));
      const actual = await readFile(path.join(fakeT3, "apps/web/public", file));
      assert.equal(sha256(actual), sha256(expected), `web icon mismatch: ${file}`);
    }

    const rubatoPng = await readFile(path.join(integrationRoot, "assets/Rubato.png"));
    for (const rel of ["assets/prod/black-macos-1024.png", "assets/prod/black-universal-1024.png"]) {
      assert.equal(sha256(await readFile(path.join(fakeT3, rel))), sha256(rubatoPng), rel);
    }

    const rubatoIco = await readFile(path.join(integrationRoot, "assets/Rubato.ico"));
    for (const rel of ["assets/prod/prod-windows.ico", "assets/dev/dev-windows.ico"]) {
      assert.equal(sha256(await readFile(path.join(fakeT3, rel))), sha256(rubatoIco), rel);
    }
  } finally {
    await rm(fakeT3, { recursive: true, force: true });
  }
});
