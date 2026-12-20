// Render the production project rows with deterministic devices and activity, never a live catalog.
// Run inside with-test-tree.sh after the scoped web install; the lab supplies capture-ui.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tree = process.env.RUBATO_TEST_TREE;
assert(tree && process.cwd() === tree && /rubato-t3-check\.[^/]+\/t3$/.test(tree));
const capture = fileURLToPath(new URL("../../../../ops/capture-ui.mjs", import.meta.url));
const web = path.join(tree, "apps/web");
const component = name => path.join(web, "src/components", name);
const source = await readFile(component("settings/RubatoProjectListSettings.tsx"), "utf8");
const row = source.slice(source.indexOf("function ProjectListRow("), source.indexOf("export function RubatoProjectListSettings"));
assert(row.includes("<RubatoProjectPresence"));
await writeFile(component("settings/PresenceRowFixture.tsx"), `
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVerticalIcon, MinusIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { cn } from "../../lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";
import { RubatoProjectPresence } from "../PresenceFixture";
import { Button } from "../ui/button";
export ${row}`);
const presence = await readFile(component("RubatoProjectPresence.tsx"), "utf8");
await writeFile(component("PresenceFixture.tsx"), presence
  .replace('import { useEnvironments } from "../state/environments";', 'export const useEnvironments = () => window.devices;')
  .replace('import { useClientSettings } from "../hooks/useSettings";',
    'const useClientSettings = selector => selector({ rubatoWorkLocations: [] });'));
await writeFile(path.join(web, "presence.html"), `<!doctype html><html lang="ko"><head><meta charset="utf-8"></head>
  <body><div id="root"></div><script type="module" src="/src/presence.tsx"></script></body></html>`);
await writeFile(path.join(web, "src/presence.tsx"), `
import "./index.css";
import { createRoot } from "react-dom/client";
import { ProjectListRow } from "./components/settings/PresenceRowFixture";
import { SettingsGroup } from "./components/settings/SettingsGroup";
import { ConnectedProjectMachines } from "./components/PresenceFixture";
import { useWorkActivity } from "./lib/rubatoWorkLocation";
import { machineOptions } from "./lib/rubatoMachines";
import { setUiLanguage } from "./rubatoI18n";
import { applyThemePalette } from "./themePalette";
const device = (environmentId, label, os, extra = {}) => ({
  environmentId, label, connection: { phase: "connected" },
  serverConfig: { environment: { platform: { os, machine: os === "darwin" ? "laptop" : "desktop" }, ...extra } },
});
const environments = [
  device("mac", "WY@Mac", "darwin"),
  device("win", "WY-DESKTOP", "windows", { desktopHostScope: "desktop" }),
  device("wsl", "WY-DESKTOP WSL (Ubuntu-24.04)", "linux", { desktopHostScope: "desktop", wslDistro: "Ubuntu-24.04" }),
];
window.devices = { environments };
const groups = [
  ["studio", "C:\\\\Users\\\\reader\\\\studio", ["win"], "blue"],
  ["field-notes", "/Users/reader/field-notes", ["mac", "wsl"], "green"],
  ["sound-lab", "/Users/reader/sound-lab", ["mac"], "orange"],
  ["chart-editor", "/home/reader/code/chart-editor", ["wsl"], "purple"],
].map(([name, workspaceRoot, ids, color]) => ({
  id: name, projectKey: name, title: name, displayName: name, environmentId: ids[0], workspaceRoot,
  projectIcon: { kind: "monogram", text: name[0].toUpperCase(), color },
  memberProjectRefs: ids.map(environmentId => ({ environmentId, projectId: name })),
}));
useWorkActivity.setState({ "field-notes": { state: "synced" }, "sound-lab": { state: "moving" } });
const dark = matchMedia("(prefers-color-scheme: dark)");
function paint() {
  document.documentElement.classList.toggle("dark", dark.matches);
  applyThemePalette(location.search.includes("dusk") ? "dusk" : "ocean", dark.matches ? "dark" : "light");
}
dark.addEventListener("change", paint);
paint();
await setUiLanguage("ko");
const machines = machineOptions(environments);
if (machines.length !== 2) throw Error("Expected the two desktop backends to be one machine");
createRoot(document.getElementById("root")).render(
  <main data-settings-page-scroll="" className="mx-auto max-w-2xl space-y-7 p-5">
    <ConnectedProjectMachines />
    <section className="space-y-2">
      <h2 className="px-4 text-sm font-medium">내 프로젝트</h2>
      <SettingsGroup>{groups.map(group => <ProjectListRow key={group.id} group={group} listed activity="" />)}</SettingsGroup>
    </section>
  </main>);
`);

// capture-ui expects a session health check. No other requests, credentials or profiles are needed.
const api = createServer((req, res) => {
  if (req.url !== "/api/auth/session") return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "application/json" }).end('{"authenticated":true}');
}).listen(0, "127.0.0.1");
await once(api, "listening");
try {
  for (const [theme, width, offset] of [["ocean", 712, 0], ["dusk", 400, 1]]) {
    const child = spawn(process.execPath, [capture, `/presence.html?${theme}`, "--ephemeral", "--no-sync",
      "--out", process.env.RUBATO_CAPTURE_OUT || "/tmp/rubato-unified-ux", "--lang", "ko", "--name", theme,
      "--width", String(width), "--height", "490", "--wait", "900"], {
      stdio: "inherit", env: { ...process.env, RUBATO_UI_PREVIEW_DIR: tree,
        RUBATO_CAPTURE_PROFILE_DIR: path.join(tree, `preview-${theme}`), RUBATO_SERVER_PORT: String(api.address().port),
        RUBATO_PREVIEW_PORT: String(25841 + offset), RUBATO_CAPTURE_CDP_PORT: String(25851 + offset) },
    });
    assert.equal((await once(child, "exit"))[0], 0);
  }
} finally {
  api.close();
}
