import "~/index.css";
import "~/rubatoPolish.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { applyThemePalette } from "../../themePalette";
import { setUiLanguage } from "../../rubatoI18n";
import { RubatoConnectionsAndDevicesPage } from "./RubatoConnectionsAndDevicesPage";

const fixture = vi.hoisted(() => {
  const environments = ["mac", "server", "win"].map((environmentId, i) => ({
    environmentId, label: ["Studio", "server", "PC"][i], entry: { enabled: true, target: {} },
    connection: { phase: "connected" }, serverConfig: { environment: { platform: { os: ["darwin", "linux", "windows"][i], arch: "arm64" } } },
  }));
  const projects = environments.flatMap(({ environmentId }, i) =>
    ["book", "guide", "lab", "desk", "notes", "archive", "workbench", "photos", "games"].slice(0, i === 0 ? 9 : 4)
      .map(id => ({ id, title: id, environmentId, workspaceRoot: `/${environmentId}/${id}` })));
  const links = ["book", "guide", "lab"].map((key, index) => {
    const members = environments.filter((_, i) => index !== 2 || i !== 1).map(({ environmentId }) => ({ environmentId, projectId: key }));
    return { key, members, preferred: members[1] };
  });
  return { environments, projects, links, welcome: false, peer: false };
});
vi.mock("../../state/environments", async original => ({ ...await original<Record<string, unknown>>(),
  useEnvironments: () => ({ environments: fixture.welcome ? fixture.environments.slice(0, 1) : fixture.peer ? fixture.environments.slice(0, 2) : fixture.environments }), usePrimaryEnvironmentId: () => "mac",
}));
vi.mock("../../state/entities", async original => ({ ...await original<Record<string, unknown>>(), useProjects: () => fixture.welcome ? [] : fixture.projects }));
vi.mock("../../state/peerLinks", async original => {
  const { Atom } = await import("effect/reactivity");
  const permission = Atom.make(true);
  const actual = await original<typeof import("../../state/peerLinks")>();
  return { ...actual, usePeerLinkHosts: () => fixture.peer ? [fixture.environments[0]] : [],
    peerLinkEnvironment: { ...actual.peerLinkEnvironment, list: () => "peer-list", pairClient: { permissionAtom: () => permission } } };
});
vi.mock("../../state/query", async original => {
  const actual = await original<typeof import("../../state/query")>();
  return { ...actual, useEnvironmentQuery: (request: unknown) => request === "peer-list" ? { data: { links: [
    { environmentId: "win", label: "PC", status: "reachable", access: "full-access", urls: ["https://pc.example.ts.net"] },
  ] } } : { data: null } };
});
vi.mock("../../state/rubatoHttp", async original => ({ ...await original<Record<string, unknown>>(),
  postRubato: async () => ({ environmentId: "win", projects: [{ projectId: "peer", title: "Peer folder", workspaceRoot: "/peer" }], nextCursor: null }) }));
vi.mock("../../state/session", async original => ({ ...await original<Record<string, unknown>>(), useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(["mac", "server", "win"]) }));
vi.mock("../../state/rubatoCompanion", async original => ({ ...await original<Record<string, unknown>>(), useWithoutCompanionProjects: (items: unknown) => items }));
vi.mock("../../hooks/useSettings", async original => ({ ...await original<Record<string, unknown>>(),
  useClientSettings: (pick: (s: unknown) => unknown) => pick({ rubatoWorkLocations: fixture.welcome ? [] : fixture.links, loadBalancingWeights: {} }),
}));
vi.mock("./AccessClientsSettings", () => ({ useAccessClients: () => ({ rows: fixture.welcome ? [] : [
  { kind: "device", deviceType: "mobile", key: "client", name: "iPhone", places: [{ environment: { label: "Studio" }, sessions: [] }] },
] }) }));
vi.mock("./EnvironmentRow", async original => ({ ...await original<Record<string, unknown>>(),
  EnvironmentTransportLabel: ({ environment }: { environment: { environmentId: string } }) => environment.environmentId === "mac" ? "This machine" : "SSH" }));

it("shows a single add action, highlights every linked copy and never bridges across an unrelated machine", async ({ onTestFinished }) => {
  await setUiLanguage("ko");
  onTestFinished(() => setUiLanguage("en"));
  const capture = async (name: string) => {
    if (!import.meta.env.VITE_RUBATO_SCREENSHOTS) return;
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 220));
    await page.screenshot({ path: `connections-${name}.png` });
  };
  const surface = () => <div className="flex h-dvh min-w-0 flex-col bg-background text-foreground"><RubatoConnectionsAndDevicesPage key={`${fixture.welcome}:${fixture.peer}`} /></div>;
  fixture.welcome = true;
  await page.viewport(1130, 940);
  applyThemePalette("ocean", "light");
  await using screen = await render(surface());
  const add = screen.getByRole("button", { name: "기기 추가하기" });
  await expect.element(add).toBeVisible();
  await capture("home");
  await add.click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await capture("picker");
  await userEvent.keyboard("{Escape}");
  fixture.welcome = false;
  fixture.peer = true;
  await screen.rerender(surface());
  await expect.element(screen.getByText("Peer folder")).toBeVisible();
  await expect.element(screen.getByText(/Tailscale 피어/)).toBeVisible();
  await capture("peer");
  fixture.peer = false;
  await screen.rerender(surface());
  const root = screen.container;
  await vi.waitFor(() => expect(root.querySelectorAll(".rb-bridge"),root.textContent ?? "").toHaveLength(4));
  const endpoints = [...root.querySelectorAll<HTMLElement>(".rb-folder button")].filter(node => node.textContent?.startsWith("lab"));
  expect(endpoints.map(node => node.innerText)).toEqual([expect.stringContaining("PC"), "lab", expect.stringContaining("Studio")]);
  await capture("linked");
  await screen.getByText("book", { exact: true }).first().hover();
  await vi.waitFor(() => expect(root.querySelectorAll(".rb-folder[data-lit]")).toHaveLength(3));
  await screen.getByText("lab", { exact: true }).first().hover();
  await vi.waitFor(() => expect(root.querySelectorAll(".rb-folder[data-lit]")).toHaveLength(2));
  for (const [theme, width] of [["ocean", 1130], ["dusk", 390]] as const) {
    document.documentElement.classList.add("dark");
    applyThemePalette(theme, "dark");
    await page.viewport(width, 940);
    await capture(theme);
    const grid = root.querySelector<HTMLElement>(".rb-device-grid")!;
    expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth + 1);
  }
  document.documentElement.classList.remove("dark");
});
